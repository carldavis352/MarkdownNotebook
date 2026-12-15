/**
 * highlight.js publishes no types for its single-language modules. Each one default-exports a
 * LanguageFn; declaring that once here keeps the imports in highlight.ts typed.
 */
declare module 'highlight.js/lib/languages/*' {
  import type { LanguageFn } from 'highlight.js';
  const language: LanguageFn;
  export default language;
}
