import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import plaintext from 'highlight.js/lib/languages/plaintext';
import powershell from 'highlight.js/lib/languages/powershell';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import shell from 'highlight.js/lib/languages/shell';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

/**
 * Colours for fenced code blocks, by the language named after the opening fence.
 *
 * Only these grammars are bundled (highlight.js has nearly 200): each one is downloaded by every
 * visitor. Their aliases come with them, so `js`, `ts`, `sh`, `ps1`, `py`, `yml`, `html` and
 * `toml` work too. Nothing is guessed: a block with no language, or one not listed, is shown as
 * plain text, which is better than a wrong guess on a short snippet.
 */
const LANGUAGES = {
  bash, c, cpp, csharp, css, diff, dockerfile, go, ini, java, javascript, json, kotlin, markdown, php,
  plaintext, powershell, python, ruby, rust, shell, sql, swift, typescript, xml, yaml,
};

for (const [name, language] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, language);

export interface Highlighted {
  /** Markup with `hljs-*` spans; highlight.js escapes the code itself. */
  html: string;
  /** The language's own name, for the label above the block ("PowerShell" for `ps1`). */
  label: string;
}

/** `code` highlighted as `lang`, or null when that language is not bundled. */
export function highlightCode(code: string, lang: string): Highlighted | null {
  const name = lang.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const language = name ? hljs.getLanguage(name) : undefined;
  if (!language) return null;
  try {
    // A note is where half-finished code lives: colour what can be coloured rather than give up.
    return { html: hljs.highlight(code, { language: name, ignoreIllegals: true }).value, label: language.name ?? name };
  } catch {
    return null;
  }
}
