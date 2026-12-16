import { describe, expect, it, vi } from 'vitest';
import { pdfFrameSrc, trustedPdfFrame } from './pdf-frame';

const listed = (path: string) => ({ path, kind: 'pdf' as const });

/** A sanitizer that records what it was asked to trust. */
function spyTrust() {
  const bypassSecurityTrustResourceUrl = vi.fn((url: string) => ({ trusted: url }));
  return { bypassSecurityTrustResourceUrl };
}

describe('framing a PDF from the notebook', () => {
  it('builds the address itself, each part encoded, on this origin', () => {
    expect(pdfFrameSrc('attachments/Seed list.pdf', listed('attachments/Seed list.pdf'), '/api')).toBe('/api/files/attachments/Seed%20list.pdf');
    expect(pdfFrameSrc('a b+c&d=e #1?.pdf', listed('a b+c&d=e #1?.pdf'), '/api')).toBe('/api/files/a%20b%2Bc%26d%3De%20%231%3F.pdf');
    expect(pdfFrameSrc('Kit’s plan é.PDF', listed('Kit’s plan é.PDF'), '/api/notebooks/acme-co')).toBe('/api/notebooks/acme-co/files/Kit%E2%80%99s%20plan%20%C3%A9.PDF');
    const trust = spyTrust();
    expect(trustedPdfFrame(trust, 'Seed list.pdf', listed('Seed list.pdf'), '/api')).toEqual({ trusted: '/api/files/Seed%20list.pdf' });
    expect(trust.bypassSecurityTrustResourceUrl).toHaveBeenCalledTimes(1);
  });

  it('never trusts anything else', () => {
    const hostile = [
      'https://example.com/a.pdf',
      'http:a.pdf',
      'javascript:alert(1)//.pdf',
      'JavaScript:alert(1).pdf',
      'data:application/pdf;base64,JVBERi0=.pdf',
      '//example.com/a.pdf',
      '/etc/a.pdf',
      '../a.pdf',
      'attachments/../../a.pdf',
      'attachments/./a.pdf',
      'attachments//a.pdf',
      'attachments\\..\\a.pdf',
      '..\\a.pdf',
      'a%2f..%2fb.pdf',
      'a%2F..%2Fb.pdf',
      '%2e%2e/a.pdf',
      'a%5cb.pdf',
      'a%252fb.pdf',
      'a\u0000.pdf',
      'a\nb.pdf',
      'notes.md',
      'picture.png',
      '',
    ];
    const trust = spyTrust();
    for (const path of hostile) {
      // Even when a listing (wrongly) holds it.
      expect(trustedPdfFrame(trust, path, listed(path), '/api'), path).toBeNull();
    }
    // Not in the listing, listed as something else, or listed under another path.
    expect(trustedPdfFrame(trust, 'a.pdf', null, '/api')).toBeNull();
    expect(trustedPdfFrame(trust, 'a.pdf', undefined, '/api')).toBeNull();
    expect(trustedPdfFrame(trust, 'a.pdf', { path: 'a.pdf', kind: 'other' }, '/api')).toBeNull();
    expect(trustedPdfFrame(trust, 'a.pdf', listed('b.pdf'), '/api')).toBeNull();
    // Not a string at all.
    expect(trustedPdfFrame(trust, 42, listed('42'), '/api')).toBeNull();
    // A base that is not this app's API.
    for (const base of ['https://example.com/api', '//example.com/api', '/api/../x', 'javascript:', '/api/notebooks/a/b', '/api?x=1']) {
      expect(trustedPdfFrame(trust, 'a.pdf', listed('a.pdf'), base), base).toBeNull();
    }
    expect(trust.bypassSecurityTrustResourceUrl).not.toHaveBeenCalled();
  });
});
