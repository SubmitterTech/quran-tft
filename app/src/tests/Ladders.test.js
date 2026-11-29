import fs from 'fs';
import path from 'path';
import postcss from 'postcss';

// What Tailwind gives each size class: font size and line height in px.
const TAILWIND = { base: [16, 24], lg: [18, 28], xl: [20, 28], '2xl': [24, 32], '3xl': [30, 36], '4xl': [36, 40], '5xl': [48, 48] };
const BREAKPOINTS = { md: 768, lg: 1024, xl: 1280 };

// The classes each ladder replaced, as they stood in the components.
const REPLACED = {
  'rl-main': 'text-lg md:text-xl lg:text-2xl',
  'rl-title': 'text-lg md:text-xl lg:text-2xl',
  'rl-apptitle': 'text-lg md:text-xl lg:text-2xl',
  'rl-besmele': 'text-base md:text-lg lg:text-xl xl:text-2xl',
  'rl-note': 'text-lg lg:text-xl xl:text-2xl',
  'rl-small': 'text-base md:text-lg lg:text-xl',
  'rl-h1': 'text-3xl',
  'rl-h3': 'text-lg',
  'rl-fa-main': 'text-3xl md:text-4xl lg:text-5xl',
  'rl-fa-title': 'text-2xl md:text-3xl lg:text-4xl',
  'rl-fa-small': 'text-2xl md:text-3xl lg:text-4xl',
  'rl-fa-besmele': 'text-2xl md:text-3xl lg:text-4xl xl:text-5xl',
  'rl-fa-app': 'text-2xl md:text-3xl lg:text-4xl xl:text-5xl',
  'rl-fa-apptitle': 'text-2xl md:text-3xl lg:text-4xl xl:text-5xl',
};

const before = (ladder, width) => {
  let size = null;
  REPLACED[ladder].split(' ').forEach((token) => {
    const [prefix, name] = token.includes(':') ? token.split(':') : [null, token];
    if (!prefix || width >= BREAKPOINTS[prefix]) {
      size = TAILWIND[name.replace('text-', '')];
    }
  });
  return size;
};

const toPx = (value) => {
  const product = value.match(/^calc\(([\d.]+)rem \* (\d+) \/ (\d+)\)$/);
  if (product) {
    return (parseFloat(product[1]) * 16 * Number(product[2])) / Number(product[3]);
  }
  const plain = value.match(/^([\d.]+)rem$/);
  if (!plain) {
    throw new Error(`a ladder value this test cannot read: ${value}`);
  }
  return parseFloat(plain[1]) * 16;
};

// Every rule that sets a ladder's size or line height, with the width it starts at.
const rules = [];
postcss.parse(fs.readFileSync(path.join(__dirname, '..', 'index.css'), 'utf8')).walkRules((rule) => {
  const declared = {};
  rule.walkDecls(/^--rl-(fs|lh)$/, (decl) => {
    declared[decl.prop] = toPx(decl.value);
  });
  if (!Object.keys(declared).length) {
    return;
  }
  const media = rule.parent.type === 'atrule' && rule.parent.name === 'media' ? rule.parent.params : null;
  const from = media === null ? 0 : Number((media.match(/^\(min-width: (\d+)px\)$/) || [])[1]);
  if (Number.isNaN(from)) {
    throw new Error(`a media condition this test cannot read: ${media}`);
  }
  rule.selectors.forEach((selector) => {
    const match = selector.trim().match(/^(\.large-screen )?\.(rl-[a-z0-9-]+)$/);
    if (!match) {
      throw new Error(`a selector this test cannot read: ${selector}`);
    }
    rules.push({ ladder: match[2], large: Boolean(match[1]), from, declared, order: rules.length });
  });
});

// The size a ladder comes out at: a rule under large-screen beats a plain one, a later rule an
// earlier one.
const after = (ladder, width, largeScreen) => {
  const result = {};
  rules
    .filter((rule) => rule.ladder === ladder && width >= rule.from && (largeScreen || !rule.large))
    .sort((a, b) => (Number(a.large) - Number(b.large)) || (a.order - b.order))
    .forEach((rule) => Object.assign(result, rule.declared));
  return [result['--rl-fs'], result['--rl-lh']];
};

const WIDTHS = [320, 360, 375, 414, 430, 599, 600, 601, 667, 767, 768, 800, 839, 840, 844, 932, 1023, 1024, 1100, 1279, 1280, 1440, 1920];
const LADDERS = Object.keys(REPLACED);

describe('reading size ladders', () => {
  it('covers every ladder the stylesheet defines', () => {
    expect([...new Set(rules.map((rule) => rule.ladder))].sort()).toEqual([...LADDERS].sort());
  });

  it('leaves a phone exactly what it had at every width, upright or on its side', () => {
    LADDERS.forEach((ladder) => {
      WIDTHS.forEach((width) => {
        expect([ladder, width, ...after(ladder, width, false)]).toEqual([ladder, width, ...before(ladder, width)]);
      });
    });
  });

  it('leaves Persian exactly what it had on every screen', () => {
    LADDERS.filter((ladder) => ladder.startsWith('rl-fa-')).forEach((ladder) => {
      WIDTHS.forEach((width) => {
        expect([ladder, width, ...after(ladder, width, true)]).toEqual([ladder, width, ...before(ladder, width)]);
      });
    });
  });

  it('leaves a large screen narrower than 600 px what it had', () => {
    LADDERS.forEach((ladder) => {
      WIDTHS.filter((width) => width < 600).forEach((width) => {
        expect([ladder, width, ...after(ladder, width, true)]).toEqual([ladder, width, ...before(ladder, width)]);
      });
    });
  });

  it('gives a large screen 20 px from 600 px and 28 px from 840 px', () => {
    const third = (28 * 4) / 3;
    expect(after('rl-main', 599, true)).toEqual([18, 28]);
    expect(after('rl-main', 600, true)).toEqual([20, 28]);
    expect(after('rl-main', 839, true)).toEqual([20, 28]);
    expect(after('rl-main', 840, true)).toEqual([28, third]);
    expect(after('rl-main', 1920, true)).toEqual([28, third]);
    ['rl-title', 'rl-apptitle'].forEach((ladder) => {
      WIDTHS.forEach((width) => {
        expect([ladder, width, ...after(ladder, width, true)]).toEqual([ladder, width, ...after('rl-main', width, true)]);
      });
    });
    expect(after('rl-small', 600, true)).toEqual([18, 28]);
    expect(after('rl-small', 840, true)).toEqual([24, 32]);
    expect(after('rl-small', 1920, true)).toEqual([24, 32]);
    expect(after('rl-note', 839, true)).toEqual([18, 28]);
    expect(after('rl-note', 840, true)).toEqual([24, 32]);
    expect(after('rl-note', 1279, true)).toEqual([24, 32]);
    expect(after('rl-note', 1280, true)).toEqual([28, third]);
    expect(after('rl-besmele', 600, true)).toEqual([18, 28]);
    expect(after('rl-besmele', 840, true)).toEqual([24, 32]);
    expect(after('rl-besmele', 1280, true)).toEqual([28, third]);
  });

  it('never gives a size a line height other than the one that size was fitted with', () => {
    const fitted = { 16: 24, 18: 28, 20: 28, 24: 32, 28: (28 * 4) / 3, 30: 36, 36: 40, 48: 48 };
    LADDERS.forEach((ladder) => {
      WIDTHS.forEach((width) => {
        [false, true].forEach((largeScreen) => {
          const [size, lineHeight] = after(ladder, width, largeScreen);
          expect([ladder, width, largeScreen, size, lineHeight]).toEqual([ladder, width, largeScreen, size, fitted[size]]);
        });
      });
    });
  });
});
