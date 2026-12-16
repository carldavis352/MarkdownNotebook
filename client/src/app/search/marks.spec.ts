import { describe, expect, it } from 'vitest';
import { markTerms, queryTerms } from './marks';

describe('marking matches', () => {
  it('takes the words and phrases of a query, not its tags', () => {
    expect(queryTerms('Tomato "Roast the" tag:recipe #garden is:starred tag:"seed swap"')).toEqual(['tomato', 'roast the']);
  });

  it('splits text into plain parts and matches, in any case', () => {
    expect(markTerms('Roast the Tomatoes; tomato soup', ['tomato'])).toEqual([
      { text: 'Roast the ', hit: false },
      { text: 'Tomato', hit: true },
      { text: 'es; ', hit: false },
      { text: 'tomato', hit: true },
      { text: ' soup', hit: false },
    ]);
  });

  it('prefers the longer of two overlapping terms, and leaves text with no terms whole', () => {
    expect(markTerms('tomatoes', ['tom', 'tomatoes'])).toEqual([{ text: 'tomatoes', hit: true }]);
    expect(markTerms('<b>soup</b>', [])).toEqual([{ text: '<b>soup</b>', hit: false }]);
  });
});
