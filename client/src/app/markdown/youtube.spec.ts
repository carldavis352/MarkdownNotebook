// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { bestTime, timeLimit } from '../../testing/timing';
import { isVideoLine } from '../editor/file-embeds';
import { renderMarkdown } from './markdown';
import { embedUrl, playVideo, youTubeId } from './youtube';

const ID = 'dQw4w9WgXcQ';

/** Rendered HTML in a page, as the preview and block cards put it. */
function drawn(markdown: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = renderMarkdown(markdown);
  document.body.replaceChildren(host);
  return host;
}

describe('YouTube links', () => {
  it('finds the video in every kind of link to one', () => {
    for (const href of [
      `https://www.youtube.com/watch?v=${ID}`,
      `https://www.youtube.com/watch?feature=share&v=${ID}&t=30`,
      `https://m.youtube.com/watch?v=${ID}`,
      `http://youtube.com/watch?v=${ID}`,
      `https://youtu.be/${ID}`,
      `https://youtu.be/${ID}?t=12`,
      `youtu.be/${ID}`,
      `https://www.youtube.com/shorts/${ID}`,
      `https://www.youtube.com/embed/${ID}`,
      `https://www.youtube-nocookie.com/embed/${ID}`,
      `https://www.youtube.com/live/${ID}?si=abc`,
    ]) {
      expect(youTubeId(href), href).toBe(ID);
    }
  });

  it('finds nothing in links that are not to one video', () => {
    for (const href of [
      'https://www.youtube.com/',
      'https://www.youtube.com/@gardening',
      `https://www.youtube.com/watch?v=${ID}x`,
      'https://www.youtube.com/watch?v=short',
      `https://www.youtube.com/watch?v=${ID.slice(0, 10)}"`,
      `https://youtu.be/${ID}/extra`,
      `https://youtube.com.example.com/watch?v=${ID}`,
      `https://example.com/watch?v=${ID}`,
      `https://www.youtube.com:8443/watch?v=${ID}`,
      `javascript:alert(1)//youtu.be/${ID}`,
      `ftp://youtu.be/${ID}`,
      `https://youtu.be/${'a'.repeat(3000)}`,
    ]) {
      expect(youTubeId(href), href).toBeNull();
    }
  });

  it('draws a link to a video as a placeholder that has loaded nothing from YouTube', () => {
    const page = drawn(`Pruning: [How to prune roses](https://youtu.be/${ID})`);
    const embed = page.querySelector('.yt-embed')!;
    expect(embed.getAttribute('data-yt')).toBe(ID);
    expect(page.querySelector('[data-yt-play]')?.getAttribute('aria-label')).toBe('Play video: How to prune roses');
    const open = page.querySelector<HTMLAnchorElement>('a.yt-open')!;
    expect(open.getAttribute('href')).toBe(`https://youtu.be/${ID}`);
    expect(open.textContent).toBe('How to prune roses');
    expect(open.rel).toBe('noopener noreferrer');
    // Nothing that fetches: no frame, no picture, no address but the link's own.
    expect(page.querySelector('iframe, img, [src]')).toBeNull();
  });

  it('draws a bare link and a picture link to a video the same way', () => {
    expect(drawn(`https://www.youtube.com/watch?v=${ID}`).querySelector('a.yt-open')?.textContent).toBe('Watch on YouTube');
    const page = drawn(`![Seedlings](https://youtu.be/${ID})`);
    expect(page.querySelector('.yt-embed')?.getAttribute('data-yt')).toBe(ID);
    expect(page.querySelector('a.yt-open')?.textContent).toBe('Watch on YouTube');
    expect(page.querySelector('[data-yt-play]')?.getAttribute('aria-label')).toBe('Play video');
    expect(page.querySelector('img')).toBeNull();
  });

  it('leaves other links, and links in code, alone', () => {
    const page = drawn(`[Site](https://example.com) \`https://youtu.be/${ID}\`\n\n    https://youtu.be/${ID}\n`);
    expect(page.querySelector('.yt-embed')).toBeNull();
  });

  it('does not let a note make a player of its own', () => {
    const page = drawn(`<span class="yt-embed" data-yt="${ID}"><button data-yt-play>Play</button></span><iframe src="https://www.youtube-nocookie.com/embed/${ID}"></iframe>`);
    expect(page.querySelector('[data-yt-play], [data-yt], iframe, button')).toBeNull();
  });

  it('loads the privacy-enhanced player, sandboxed, only on a click', () => {
    const page = drawn(`[Pruning](https://youtu.be/${ID})`);
    const play = page.querySelector<HTMLButtonElement>('[data-yt-play]')!;
    expect(playVideo(page.querySelector('a.yt-open'))).toBe(false);
    play.click();
    const frame = page.querySelector('iframe')!;
    expect(frame.getAttribute('src')).toBe(`https://www.youtube-nocookie.com/embed/${ID}?autoplay=1`);
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-presentation allow-popups');
    expect(frame.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin');
    expect(page.querySelector('[data-yt-play]')).toBeNull();
  });

  it('checks the id again before it goes into a frame', () => {
    const embed = document.createElement('span');
    embed.className = 'yt-embed';
    embed.setAttribute('data-yt', 'x"><script>');
    const play = document.createElement('button');
    play.setAttribute('data-yt-play', '');
    embed.append(play);
    document.body.replaceChildren(embed);
    expect(playVideo(play)).toBe(true);
    expect(embed.querySelector('iframe')).toBeNull();
    expect(() => embedUrl('../../evil')).toThrow();
  });

  it('knows a line of Live mode that is only a video link', () => {
    expect(isVideoLine(`https://youtu.be/${ID}`)).toBe(true);
    expect(isVideoLine(`[Roses](https://www.youtube.com/watch?v=${ID})`)).toBe(true);
    expect(isVideoLine(`See https://youtu.be/${ID}`)).toBe(false);
    expect(isVideoLine(`[Roses](https://example.com/${ID})`)).toBe(false);
    expect(isVideoLine('[a](b) [c](d)')).toBe(false);
  });

  it('takes linear time on long lines built to be slow', () => {
    const limit = timeLimit();
    const lines = [
      '['.repeat(100_000),
      `[${'a'.repeat(499)}](${'('.repeat(100_000)}`,
      `https://www.youtube.com/watch?${'a=b&'.repeat(30_000)}v=${ID}`,
      `${'[a](b)'.repeat(20_000)}`,
    ];
    for (const line of lines) {
      expect(bestTime(() => isVideoLine(line))).toBeLessThan(limit);
      expect(bestTime(() => youTubeId(line))).toBeLessThan(limit);
    }
    // A whole note of video links (each one a few DOM nodes in jsdom, which is slow on CI runners).
    expect(bestTime(() => renderMarkdown(`[v](https://youtu.be/${ID}) `.repeat(300)))).toBeLessThan(limit);
  });
});
