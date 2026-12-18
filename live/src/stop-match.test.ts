import { describe, expect, it } from 'vitest';

import { searchStops, words, type StopEntry } from './stop-match';

const stops: StopEntry[] = [
  { id: '127', name: 'Times Sq-42 St', routes: ['1', '2', '3', '7', 'N', 'Q', 'R', 'W', 'S'] },
  { id: 'A27', name: '42 St-Port Authority Bus Terminal', routes: ['A', 'C', 'E'] },
  { id: 'R17', name: '34 St-Herald Sq', routes: ['N', 'Q', 'R', 'W'] },
  { id: 'D17', name: '34 St-Herald Sq', routes: ['B', 'D', 'F', 'M'] },
  { id: '631', name: 'Grand Central-42 St', routes: ['4', '5', '6', '7', 'S'] },
  { id: 'L06', name: '1 Av', routes: ['L'] },
  { id: '720', name: 'Hunters Point Av', routes: ['7'] },
];

const ids = (query: string): string[] => searchStops(stops, query).map((s) => s.id);

describe('words', () => {
  it('reads spelled-out words and ordinals the MTA way', () => {
    expect(words('Times Square, 42nd Street')).toEqual(['times', 'sq', '42', 'st']);
    expect(words('1st Avenue')).toEqual(['1', 'av']);
  });
});

describe('searchStops', () => {
  it('finds a stop from the start of its words', () => {
    expect(ids('times sq')[0]).toBe('127');
    expect(ids('tim')[0]).toBe('127');
  });

  it('finds every stop with a word typed, best first', () => {
    expect(ids('42 st')).toEqual(expect.arrayContaining(['127', 'A27', '631']));
  });

  it('reads "street" and "square" as the names write them', () => {
    expect(ids('times square')[0]).toBe('127');
    expect(ids('42nd street')).toContain('127');
  });

  it('forgives one wrong letter in a longer word', () => {
    expect(ids('herlad')).toEqual(expect.arrayContaining(['R17', 'D17']));
  });

  it('narrows by a line that stops there', () => {
    expect(ids('herald b')).toEqual(['D17']);
  });

  it('reads a spelled-out word typed one letter off', () => {
    expect(ids('times sqare')[0]).toBe('127');
    expect(ids('hunters point avenu')).toEqual(['720']);
  });

  it('finds a stop from its whole name', () => {
    expect(ids('Hunters Point Av')).toEqual(['720']);
    expect(ids('hunters point avenue')).toEqual(['720']);
  });

  it('finds nothing for words in no name', () => {
    expect(ids('zzz')).toEqual([]);
    expect(ids('')).toEqual([]);
  });
});
