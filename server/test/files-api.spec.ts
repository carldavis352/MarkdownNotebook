import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { pathToFileURL } from 'node:url';
import { mentioned, nameTrie, uploadName } from '../src/notes/attachments.js';
import { normalisedText, percentDecoded, rawReferences } from '../src/notes/file-refs.js';
import { decodeEntities } from '../src/notes/html-entities.js';
import { kindOf, serving, sniffed } from '../src/notes/files.js';
import { bestTime, timeLimit } from './timing.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const SVG = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2000, 7)]);

let folder: string;
let root: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'notebook-files-'));
  root = join(folder, 'Garden Journal');
  mkdirSync(root);
});

const app = (raw: Record<string, unknown> = {}) => createApp(normalizeConfig({ notesRoot: 'Garden Journal', ...raw }, folder), '1.2.3');
const HOST = '127.0.0.1:8870';
const upload = (server: ReturnType<typeof app>, data: Buffer, name: string) => request(server).post('/api/attachments').set('Host', HOST).attach('file', data, name);
const attachments = () => (existsSync(join(root, 'attachments')) ? readdirSync(join(root, 'attachments')) : []);

describe('uploading attachments', () => {
  it('saves a file in the attachments folder under a free name, never replacing one', async () => {
    const server = app();
    const first = await upload(server, PNG, 'Seed tray.png').expect(201);
    expect(first.body).toEqual({ path: 'attachments/Seed tray.png', size: PNG.length, kind: 'image' });
    expect(readFileSync(join(root, 'attachments', 'Seed tray.png'))).toEqual(PNG);
    const second = await upload(server, PNG, 'Seed tray.png').expect(201);
    expect(second.body.path).toBe('attachments/Seed tray 2.png');
    expect(attachments().sort()).toEqual(['Seed tray 2.png', 'Seed tray.png']);
  });

  it('makes names safe', () => {
    expect(uploadName('../../evil.png')).toBe('evil.png');
    expect(uploadName('C:\\Users\\you\\Pictures\\Robin.JPG')).toBe('Robin.jpg');
    expect(uploadName('a#b|c [1]^%.PNG')).toBe('a-b-c -1---.png');
    expect(uploadName('CON.png')).toBe('file.png');
    expect(uploadName('...hidden.png')).toBe('hidden.png');
    expect(uploadName('Draft~1.png')).toBe('Draft-1.png');
    expect(uploadName('.png')).toBeNull();
    expect(uploadName('~.png')).toBe('~.png');
    expect(uploadName(' ..png')).toBe('file.png');
    expect(uploadName('photo\u202egnp.exe.png')).toBe('photognp.exe.png');
    expect(uploadName('a\u200bb\u2066c\u061cd.png')).toBe('abcd.png');
    expect(uploadName('page.html')).toBe('page.html');
    expect(uploadName('Plan.DOCX')).toBe('Plan.docx');
    expect(uploadName('LICENSE')).toBe('LICENSE');
    expect(uploadName('setup.exe. . ')).toBe('setup.exe');
    expect(uploadName('notes.txt:hidden')).toBe('notes.txt-hidden');
    expect(uploadName('Acme report.final draft')).toBe('Acme report.final draft');
    expect(uploadName('.bashrc')).toBeNull();
    expect(uploadName('Seed list.md')).toBeNull();
    expect(uploadName('Seed list.MD')).toBeNull();
    // Invisible characters can't hide the extension.
    expect(uploadName('cd.md\u200b')).toBeNull();
    expect(uploadName('ef.MD\u202e')).toBeNull();
    expect(uploadName('gh.m\u200bd')).toBeNull();
    expect(uploadName('q.png\u200b')).toBe('q.png');
  });

  it('refuses a note however its name is disguised, and sniffs a picture however it is spelled', async () => {
    const server = app();
    const raw = (name: string, data: Buffer) =>
      request(server)
        .post('/api/attachments')
        .set('Host', HOST)
        .set('Content-Type', 'multipart/form-data; boundary=XX')
        .send(Buffer.concat([Buffer.from(`--XX\r\nContent-Disposition: form-data; name="file"; filename*=UTF-8''${name}\r\nContent-Type: application/octet-stream\r\n\r\n`), data, Buffer.from('\r\n--XX--\r\n')]));
    await raw('cd.md%E2%80%8B', Buffer.from('# x')).expect(415);
    await raw('ef.MD%E2%80%AE', Buffer.from('# x')).expect(415);
    await raw('q.png%E2%80%8B', Buffer.from('<html></html>')).expect(415);
    expect(attachments()).toEqual([]);
  });

  it('keeps names that are not plain ASCII as they were written', async () => {
    const server = app();
    expect((await upload(server, Buffer.from('a,b\n'), 'Gärtnerei ab.md é.csv').expect(201)).body.path).toBe('attachments/Gärtnerei ab.md é.csv');
    expect((await upload(server, Buffer.from('# x'), 'ab.mdâ').expect(201)).body.path).toBe('attachments/ab.mdâ');
    expect((await upload(server, Buffer.from('# x'), 'notes.md').expect(415)).body.code).toBe('BAD_TYPE');
    expect((await upload(server, PNG, '苗床.png').expect(201)).body.path).toBe('attachments/苗床.png');
  });

  it('takes any kind of file, as the original did', async () => {
    const server = app();
    const docx = await upload(server, Buffer.from('PK\x03\x04 Acme Co'), 'Acme plan.docx').expect(201);
    expect(docx.body).toEqual({ path: 'attachments/Acme plan.docx', size: 12, kind: 'other' });
    expect((await upload(server, Buffer.from('a,b\n1,2\n'), 'harvest.csv').expect(201)).body.kind).toBe('text');
    await upload(server, Buffer.from('PK\x03\x04'), 'photos.zip').expect(201);
    await upload(server, Buffer.from('MZ\x90\x00'), 'setup.exe').expect(201);
    await upload(server, Buffer.from('MZ'), 'README').expect(201);
    await upload(server, Buffer.from('MZ'), 'README').expect(201);
    expect(attachments().sort()).toEqual(['Acme plan.docx', 'README', 'README 2', 'harvest.csv', 'photos.zip', 'setup.exe']);
  });

  it('refuses notes, and files that are not what their name says', async () => {
    const server = app();
    expect((await upload(server, Buffer.from('# Hi'), 'Seed list.md').expect(415)).body.code).toBe('BAD_TYPE');
    expect((await upload(server, Buffer.from('<html><script>alert(1)</script></html>'), 'photo.png').expect(415)).body.code).toBe('BAD_TYPE');
    await upload(server, PNG, 'photo.mp3').expect(415);
    await upload(server, Buffer.from('%PDF-1.7\n'), 'Seed list.pdf').expect(201);
    await upload(server, SVG, 'sketch.svg').expect(201);
    await upload(server, Buffer.from('<html></html>'), 'sketch.svg').expect(415);
    // Nothing half-written is left behind.
    expect(attachments().sort()).toEqual(['Seed list.pdf', 'sketch.svg']);
  });

  it('refuses a file over the size limit, and leaves nothing behind', async () => {
    const server = app({ maxUploadMB: 0.01 });
    const big = Buffer.concat([PNG, Buffer.alloc(20 * 1024)]);
    expect((await upload(server, big, 'big.png').expect(413)).body.code).toBe('TOO_LARGE');
    expect(attachments()).toEqual([]);
    await upload(server, PNG, 'small.png').expect(201);
  });

  it('refuses uploads from other websites, however they say so', async () => {
    const server = app();
    for (const [header, value] of [
      ['Origin', 'https://example.com'],
      ['Origin', 'null'],
      ['Sec-Fetch-Site', 'cross-site'],
      ['Sec-Fetch-Site', 'same-site'],
    ] as const) {
      const res = await upload(server, PNG, 'evil.png').set(header, value).expect(403);
      expect(res.body.code).toBe('ORIGIN');
    }
    expect(existsSync(join(root, 'attachments'))).toBe(false);
    await upload(server, PNG, 'ok.png').set('Origin', `http://${HOST}`).set('Sec-Fetch-Site', 'same-origin').expect(201);
  });

  it('wants one file, as multipart/form-data', async () => {
    const server = app();
    await request(server).post('/api/attachments').set('Host', HOST).send({ file: 'x' }).expect(400);
    await request(server).post('/api/attachments').set('Host', HOST).attach('other', PNG, 'a.png').expect(400);
    await request(server).post('/api/attachments').set('Host', HOST).attach('file', PNG, 'a.png').attach('file', PNG, 'b.png').expect(400);
  });

  it('lists the attachments folder in the tree, as a folder like any other', async () => {
    const server = app();
    await upload(server, PNG, 'a.png').expect(201);
    const tree = await request(server).get('/api/tree').set('Host', HOST).expect(200);
    expect(tree.body.children).toContainEqual(expect.objectContaining({ type: 'folder', path: 'attachments' }));
  });
});

describe('serving files', () => {
  beforeEach(() => {
    mkdirSync(join(root, 'attachments'));
    writeFileSync(join(root, 'attachments', 'a.png'), PNG);
    writeFileSync(join(root, 'attachments', 'sketch.svg'), SVG);
    writeFileSync(join(root, 'attachments', 'song.mp3'), MP3);
    writeFileSync(join(root, 'attachments', 'page.html'), '<script>alert(1)</script>');
    writeFileSync(join(root, 'Note.md'), 'x');
    mkdirSync(join(root, '.obsidian'));
    writeFileSync(join(root, '.obsidian', 'a.png'), PNG);
  });

  it('serves pictures with their type, and nothing the browser may guess', async () => {
    const res = await request(app()).get('/api/files/attachments/a.png').set('Host', HOST).expect(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toBeUndefined();
    expect(res.headers['content-security-policy']).toMatch(/^default-src 'none'/);
  });

  it('serves an SVG so that it can never run script as the app', async () => {
    const res = await request(app()).get('/api/files/attachments/sketch.svg').set('Host', HOST).expect(200);
    expect(res.headers['content-type']).toBe('image/svg+xml');
    expect(res.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
  });

  it('serves a PDF to show in the app’s own page, running none of its script, framed by no other site', async () => {
    writeFileSync(join(root, 'attachments', 'Seed list.pdf'), '%PDF-1.4\n/JS (app.alert(1))\n');
    const res = await request(app()).get('/api/files/attachments/Seed%20list.pdf').set('Host', HOST).expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cross-origin-resource-policy']).toBe('same-origin');
    const policy = String(res.headers['content-security-policy']);
    expect(policy).toBe("default-src 'none'; object-src 'self'; frame-ancestors 'self'; sandbox");
    expect(policy.split('; ')).toContain('sandbox');
    // No script source at all (default-src 'none' covers it), and framed only by this app.
    expect(policy).not.toMatch(/script-src|unsafe|\*|https?:/);
    expect(policy).toContain("frame-ancestors 'self'");
    // The app's own pages may frame it, and still load no plugin (object-src stays 'none' there).
    const page = await request(app()).get('/api/health').set('Host', HOST);
    expect(page.headers['content-security-policy']).toContain("frame-src 'self'");
    expect(page.headers['content-security-policy']).toContain("object-src 'none'");
    const down = await request(app()).get('/api/files/attachments/Seed%20list.pdf?download=1').set('Host', HOST).expect(200);
    expect(down.headers['content-disposition']).toMatch(/^attachment; filename="?Seed list.pdf"?$/);
  });

  it('takes a .pdf for a PDF only when it starts as one: anything else downloads, sandboxed', async () => {
    const fakes: Record<string, string> = {
      'page.pdf': '<html><script>alert(1)</script></html>',
      'drawing.pdf': '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      // A polyglot: a page first, a PDF after it (readers allow junk before the header).
      'both.pdf': '<html><script>alert(1)</script></html>\n%PDF-1.4\n%%EOF\n',
      'spaced.pdf': ' %PDF-1.4\n',
      'empty.pdf': '',
    };
    for (const [name, body] of Object.entries(fakes)) writeFileSync(join(root, 'attachments', name), body);
    writeFileSync(join(root, 'attachments', 'real.pdf'), '%PDF-1.7\n%%EOF\n');
    const server = app();
    for (const name of Object.keys(fakes)) {
      const res = await request(server).get(`/api/files/attachments/${name}`).set('Host', HOST).expect(200);
      expect(res.headers['content-type'], name).toBe('application/octet-stream');
      expect(res.headers['content-disposition'], name).toMatch(/^attachment; filename="?[a-z]+\.pdf"?$/);
      expect(res.headers['content-security-policy'], name).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
      expect(res.headers['x-content-type-options'], name).toBe('nosniff');
    }
    // The listing says the same, so the app never frames them.
    const listed = (await request(server).get('/api/files').set('Host', HOST).expect(200)).body as { path: string; kind: string }[];
    const kinds = Object.fromEntries(listed.filter((f) => f.path.endsWith('.pdf')).map((f) => [f.path.slice('attachments/'.length), f.kind]));
    expect(kinds).toEqual({ 'both.pdf': 'other', 'drawing.pdf': 'other', 'empty.pdf': 'other', 'page.pdf': 'other', 'real.pdf': 'pdf', 'spaced.pdf': 'other' });
    expect(serving('x.pdf').contentType).toBe('application/octet-stream');
    expect(serving('x.pdf', false, Buffer.from('%PDF-1.4'))).toMatchObject({ contentType: 'application/pdf', inline: true });
  });

  it('sends text as plain text, never as a page, and other files as downloads, sandboxed', async () => {
    const res = await request(app()).get('/api/files/attachments/page.html').set('Host', HOST).expect(200);
    expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(res.headers['content-disposition']).toBeUndefined();
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.text).toBe('<script>alert(1)</script>');
    writeFileSync(join(root, 'attachments', 'report.docx'), 'PK');
    const other = await request(app()).get('/api/files/attachments/report.docx').set('Host', HOST).expect(200);
    expect(other.headers['content-type']).toBe('application/octet-stream');
    expect(other.headers['content-disposition']).toMatch(/^attachment; filename="?report.docx"?$/);
    expect(other.headers['content-security-policy']).toContain('sandbox');
    const down = await request(app()).get('/api/files/attachments/a.png?download=1').set('Host', HOST).expect(200);
    expect(down.headers['content-disposition']).toMatch(/^attachment; filename="?a.png"?$/);
    expect(down.headers['content-type']).toBe('image/png');
  });

  it('serves each kind of file with the headers for its class', async () => {
    const files: Record<string, string | Buffer> = {
      'a.png': PNG,
      'Seed list.pdf': '%PDF-1.7\n',
      'harvest.csv': 'a,b\n',
      'Acme plan.docx': 'PK',
      'photos.zip': 'PK',
      'setup.exe': 'MZ',
      'tool.dll': 'MZ',
      'run.bat': '@echo off',
      'run.cmd': '@echo off',
      'script.ps1': 'Write-Host hi',
      'script.vbs': 'MsgBox 1',
      'script.js': 'alert(1)',
      'install.msi': 'x',
      'Shortcut.lnk': 'L',
      'Site.url': '[InternetShortcut]\nURL=https://example.com',
      'saver.scr': 'MZ',
      'old.com': 'MZ',
      'app.hta': '<script>alert(1)</script>',
      'app.jar': 'PK',
      'build.sh': 'echo hi',
      'SETUP.EXE': 'MZ',
    };
    for (const [name, data] of Object.entries(files)) writeFileSync(join(root, 'attachments', name), data);
    const get = (name: string, query = '') => request(app()).get(`/api/files/attachments/${encodeURIComponent(name)}${query}`).set('Host', HOST).expect(200);
    // Shown in the page: the allow-listed types only.
    for (const [name, type] of [['a.png', 'image/png'], ['Seed list.pdf', 'application/pdf'], ['harvest.csv', 'text/plain; charset=utf-8']] as const) {
      const res = await get(name);
      expect(res.headers['content-type']).toBe(type);
      expect(res.headers['content-disposition']).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    }
    // Everything else, and above all programs, scripts and shortcuts: plain bytes, to download, sandboxed.
    const downloads = Object.keys(files).filter((n) => !['a.png', 'Seed list.pdf', 'harvest.csv'].includes(n));
    for (const name of downloads) {
      for (const query of ['', '?download=1']) {
        const res = await get(name, query);
        expect(res.headers['content-type'], name).toBe('application/octet-stream');
        expect(res.headers['content-disposition'], name).toMatch(/^attachment; filename=/);
        expect(res.headers['x-content-type-options'], name).toBe('nosniff');
        expect(res.headers['content-security-policy'], name).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
      }
    }
  });

  it('answers range requests, for audio and video', async () => {
    const res = await request(app()).get('/api/files/attachments/song.mp3').set('Host', HOST).set('Range', 'bytes=0-9').expect(206);
    expect(res.headers['content-range']).toBe(`bytes 0-9/${MP3.length}`);
    expect(res.headers['content-type']).toBe('audio/mpeg');
    expect(res.headers['accept-ranges']).toBe('bytes');
    const bad = await request(app()).get('/api/files/attachments/song.mp3').set('Host', HOST).set('Range', `bytes=${MP3.length + 10}-`).expect(416);
    expect(bad.headers['content-type']).toMatch(/^application\/json/);
    expect(bad.body.code).toBe('RANGE');
  });

  it('serves no notes, nothing outside the notebook, and nothing in dot folders', async () => {
    const server = app();
    await request(server).get('/api/files/Note.md').set('Host', HOST).expect(400);
    await request(server).get('/api/files/.obsidian/a.png').set('Host', HOST).expect(400);
    await request(server).get('/api/files/attachments/..%2F..%2Fsecret.png').set('Host', HOST).expect(400);
    await request(server).get('/api/files/attachments/missing.png').set('Host', HOST).expect(404);
    await request(server).get('/api/files/attachments').set('Host', HOST).expect(404);
    // Not to other websites' pages either.
    await request(server).get('/api/files/attachments/a.png').set('Host', HOST).set('Sec-Fetch-Site', 'cross-site').expect(403);
  });

  it('lists the files that are not notes', async () => {
    const res = await request(app()).get('/api/files').set('Host', HOST).expect(200);
    const files = res.body as { path: string; size: number; kind: string; modifiedMs: number; createdMs: number }[];
    for (const f of files) {
      expect(f.modifiedMs).toBeGreaterThan(0);
      expect(f.createdMs).toBeLessThanOrEqual(f.modifiedMs);
    }
    expect(files.map(({ path, size, kind }) => ({ path, size, kind }))).toEqual([
      { path: 'attachments/a.png', size: PNG.length, kind: 'image' },
      { path: 'attachments/page.html', size: 25, kind: 'text' },
      { path: 'attachments/sketch.svg', size: SVG.length, kind: 'image' },
      { path: 'attachments/song.mp3', size: MP3.length, kind: 'audio' },
    ]);
  });

  it('knows each type by its first bytes', () => {
    expect(sniffed('png', PNG)).toBe(true);
    expect(sniffed('jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(sniffed('gif', Buffer.from('GIF89a...'))).toBe(true);
    expect(sniffed('webp', Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe(true);
    expect(sniffed('wav', Buffer.from('RIFF\0\0\0\0WAVEfmt '))).toBe(true);
    expect(sniffed('webp', Buffer.from('RIFF\0\0\0\0WAVEfmt '))).toBe(false);
    const iso = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brand}\0\0\0\0${brand}mif1`)]);
    expect(sniffed('avif', iso('avif'))).toBe(true);
    expect(sniffed('mp4', iso('isom'))).toBe(true);
    expect(sniffed('m4a', iso('M4A '))).toBe(true);
    expect(sniffed('mp4', iso('avif'))).toBe(false);
    expect(sniffed('ogg', Buffer.from('OggS\0'))).toBe(true);
    expect(sniffed('webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1]))).toBe(true);
    expect(sniffed('mp3', Buffer.from([0xff, 0xfb, 0x90]))).toBe(true);
    expect(sniffed('pdf', Buffer.from('%PDF-1.4'))).toBe(true);
    expect(sniffed('pdf', Buffer.from('<html>%PDF-1.4'))).toBe(false);
    expect(sniffed('svg', Buffer.from('\ufeff  <svg viewBox="0 0 1 1"/>'))).toBe(true);
    expect(sniffed('svg', Buffer.from('<html><svg/></html>'))).toBe(true);
    expect(sniffed('svg', Buffer.from('hello <svg/>'))).toBe(false);
    expect(sniffed('exe', Buffer.from('MZ'))).toBe(false);
    expect(serving('x.pdf', false, Buffer.from('%PDF-1.4')).inline).toBe(true);
    expect(serving('x.docx')).toMatchObject({ inline: false, contentType: 'application/octet-stream' });
    expect(serving('data.csv')).toMatchObject({ inline: true, contentType: 'text/plain; charset=utf-8' });
    expect(serving('LICENSE')).toMatchObject({ inline: true, contentType: 'text/plain; charset=utf-8' });
    expect(serving('data.csv', true).inline).toBe(false);
    expect([kindOf('a.CSV'), kindOf('Makefile'), kindOf('x.py'), kindOf('x.png'), kindOf('x.docx')]).toEqual(['text', 'text', 'text', 'image', 'other']);
  });
});

describe('unused attachments', () => {
  beforeEach(() => {
    mkdirSync(join(root, 'attachments'));
    mkdirSync(join(root, 'Recipes'));
    for (const name of ['seed tray.svg', 'pesto.png', 'old sketch.png', 'Kit.JPG', 'canvas.png', 'hidden.png']) writeFileSync(join(root, 'attachments', name), PNG);
    writeFileSync(join(root, 'Recipes', 'Basil pesto.md'), '![[pesto.png|300]]\n![](../attachments/seed%20tray.svg)\n');
    writeFileSync(join(root, 'Welcome.md'), 'A photo of kit.jpg by name.\n');
    writeFileSync(join(root, 'Board.canvas'), '{"nodes":[{"file":"attachments/canvas.png"}]}');
    mkdirSync(join(root, '.trash'));
    writeFileSync(join(root, '.trash', 'Old.md'), '![[hidden.png]]');
  });

  it('lists the attachments that no note or canvas mentions', async () => {
    const res = await request(app()).get('/api/attachments/unused').set('Host', HOST).expect(200);
    expect(res.body.files.map((f: { path: string }) => f.path)).toEqual(['attachments/hidden.png', 'attachments/old sketch.png']);
    expect(res.body.scanned).toBe(3);
  });

  it('deletes only what was asked for and is still unused', async () => {
    const server = app();
    const res = await request(server)
      .post('/api/attachments/delete')
      .set('Host', HOST)
      .send({ paths: ['attachments/old sketch.png', 'attachments/pesto.png', '../outside.png', 'Recipes/Basil pesto.md'] })
      .expect(200);
    expect(res.body).toEqual({ deleted: ['attachments/old sketch.png'], kept: ['attachments/pesto.png', '../outside.png', 'Recipes/Basil pesto.md'] });
    expect(attachments()).not.toContain('old sketch.png');
    expect(existsSync(join(root, 'Recipes', 'Basil pesto.md'))).toBe(true);
    await request(server).post('/api/attachments/delete').set('Host', HOST).send({ paths: 'attachments/pesto.png' }).expect(400);
    await request(server).post('/api/attachments/delete').set('Host', HOST).set('Origin', 'https://example.com').send({ paths: ['attachments/hidden.png'] }).expect(403);
    expect(attachments()).toContain('hidden.png');
  });

  it('looks through long notes in linear time', () => {
    const long = `${'a'.repeat(190)}.png`;
    const trie = nameTrie([long, 'b.png', 'x y.png']);
    for (const text of [`${'a'.repeat(150)}.png`.repeat(800), 'a'.repeat(200_000), '.png'.repeat(50_000), '%20'.repeat(50_000)]) {
      expect(text.length).toBeGreaterThan(100_000);
      const found = new Set<number>();
      expect(
        bestTime(() => {
          mentioned(text, trie, found);
        }),
      ).toBeLessThan(timeLimit());
      expect(found.size).toBe(0);
    }
    const found = new Set<number>();
    mentioned(`see X%20Y.PNG and ${long.toUpperCase()}`, trie, found);
    expect([...found].sort()).toEqual([0, 2]);
  });
});

describe('unused attachments, linked the way the app links them', () => {
  // The browser's own code that writes the link when a file is attached.
  const client = (): Promise<{ attachmentMarkdown(note: string, file: string): string }> =>
    import(pathToFileURL(join(import.meta.dirname, '../../client/src/app/files/files.ts')).href);

  it('counts every attachment a note links to, whatever is in its name', async () => {
    const { attachmentMarkdown } = await client();
    const names = ['photo (1).png', 'Seed tray #2.png', '100% basil.png', 'Kit’s plan é ☀.png', 'a b+c&d=e.pdf', 'brackets [x].png', 'unused (2).png'];
    mkdirSync(join(root, 'attachments'));
    mkdirSync(join(root, 'Recipes', 'Old'), { recursive: true });
    for (const name of names) writeFileSync(join(root, 'attachments', name), PNG);
    const linked = names.slice(0, -1);
    writeFileSync(join(root, 'Recipes', 'Old', 'Soup.md'), linked.slice(0, 3).map((n) => attachmentMarkdown('Recipes/Old/Soup.md', `attachments/${n}`)).join('\n'));
    writeFileSync(join(root, 'Welcome.md'), linked.slice(3).map((n) => attachmentMarkdown('Welcome.md', `attachments/${n}`)).join('\n'));
    const res = await request(app()).get('/api/attachments/unused').set('Host', HOST).expect(200);
    expect(res.body.files.map((f: { path: string }) => f.path)).toEqual(['attachments/unused (2).png']);
  });

  it('keeps every file a note shows, however the note spells its name', async () => {
    const nfd = 'Caf\u0065\u0301 plan.png';
    const files = ['p08 (1).png', 'p09 (1).png', 'p10 (1).png', 'p11 (1).png', 'p12 (1).png', 'p13 (1).png', 'P14 Kit.png', nfd, 'p15 (1).png', 'gone (1).png'];
    mkdirSync(join(root, 'attachments'));
    mkdirSync(join(root, 'A', 'B'), { recursive: true });
    for (const name of files) writeFileSync(join(root, 'attachments', name), PNG);
    writeFileSync(join(root, 'Cover.md'), '---\ncover: attachments/p13%20%281%29.png\n---\nCafé plan.png\n');
    writeFileSync(
      join(root, 'A', 'B', 'Note.md'),
      [
        '<a href="../../attachments/p08%20%281%29.png">p</a>',
        '![e](../../attachments/p09%20\\(1\\).png)',
        '<IMG SRC = "../../attachments/p10%20%281%29.png">',
        '<img srcset="../../attachments/p11%20%281%29.png 2x">',
        '![](../../attachments/p12%20&#40;1&#41;.png)',
        '<img src="..\\..\\attachments\\p14%20kit.png">',
        '![](<../../attachments/p15 &lpar;1&rpar;.png>)',
      ].join('\n'),
    );
    const res = await request(app()).get('/api/attachments/unused').set('Host', HOST).expect(200);
    expect(res.body.files.map((f: { path: string }) => f.path)).toEqual(['attachments/gone (1).png']);
    expect(normalisedText('A\\(1\\)%20&#x28;&amp;\\x')).toBe('a(1) (&/x');
  });

  it('keeps a file a note names only with rarer character references', async () => {
    const files = ['p20 (1).png', 'p21 #2.png', 'p22 100%.png', 'p23 a&b.png', 'p24 Café.png', 'p25 plan.png', 'p26 x.png', 'gone (1).png'];
    mkdirSync(join(root, 'attachments'));
    for (const name of files) writeFileSync(join(root, 'attachments', name), PNG);
    writeFileSync(
      join(root, 'Note.md'),
      [
        '<img src="attachments&sol;p20&#32&lpar;1&rpar;&period;png">',
        '![](attachments&bsol;p21&#x20&num;2&period;png)',
        '<img src="attachments/p22&#32;100&percnt;.png">',
        '<img src="attachments/p23 a&ampb&period;png">',
        '<img src="attachments/p24 Caf&eacute.png">',
        '<img src="attachments/p25&#0000000032;plan.png">',
        '<img src="attachments/p26&#x000020x&period;png">',
      ].join('\n'),
    );
    const res = await request(app()).get('/api/attachments/unused').set('Host', HOST).expect(200);
    expect(res.body.files.map((f: { path: string }) => f.path)).toEqual(['attachments/gone (1).png']);
  });

  it('decodes character references as a browser does', () => {
    expect(decodeEntities('&period;&NewLine;&Tab;&lpar;&rpar;&sol;&bsol;&percnt;&num;&amp;&AMP;&quot')).toBe('.\n\t()/\\%#&&"');
    expect(decodeEntities('&#32x &#x28y &#40;&#0040; &#X29;')).toBe(' x (y (( )');
    expect(decodeEntities('&eacute &Eacute; &copy2026 &notit; &nbsp;&times;')).toBe('é É ©2026 ¬it; \u00a0×');
    // Unknown names, and known ones that need a `;`, stay as written.
    expect(decodeEntities('&lpar &bogus; &; & &#; &#x;')).toBe('&lpar &bogus; &; & &#; &#x;');
    // Out of range, nothing, a surrogate: U+FFFD. 128-159 are windows-1252.
    expect(decodeEntities('&#0;&#xD800;&#1114112;&#99999999999999;&#146;&#150;&#129;')).toBe('\ufffd\ufffd\ufffd\ufffd\u2019\u2013\u0081');
    expect(normalisedText('A&period;PNG &#32x')).toBe('a.png  x');
  });

  it('reads destinations, src attributes, references and wikilinks, decoding safely', () => {
    const text = '![a](<x y.png>) [b](p%20%281%29.png#frag "t") <img src="q.png"> <audio src=r.mp3>\n[ref]: s%ZZ.png\n![[t.png|300]] [[u#h]]';
    expect(rawReferences(text).map((r) => r.target).sort()).toEqual(['p%20%281%29.png#frag', 'q.png', 'r.mp3', 's%ZZ.png', 't.png', 'u', 'x y.png']);
    expect(percentDecoded('p%20%281%29%E2%82.png%')).toBe('p (1)%E2%82.png%');
  });

  it('reads long, hostile notes in linear time', () => {
    for (const text of ['](('.repeat(40_000), '](<'.repeat(40_000), 'src="'.repeat(30_000), 'src=a'.repeat(200_000), `src="${'a'.repeat(1990)}`.repeat(300), '[['.repeat(60_000), '[x]: '.repeat(30_000), `](${'a'.repeat(150_000)}`, '%E2%82'.repeat(30_000), '%F0'.repeat(50_000), '&#'.repeat(60_000), `&#${'0'.repeat(150_000)}`, `&${'a'.repeat(150_000)}`, '&ampx'.repeat(30_000), `&#x${'f'.repeat(150_000)}`]) {
      expect(
        bestTime(() => {
          rawReferences(text);
          percentDecoded(text);
          normalisedText(text);
          decodeEntities(text);
        }),
      ).toBeLessThan(timeLimit());
    }
  });
});
