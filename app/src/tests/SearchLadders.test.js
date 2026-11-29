import fs from 'fs';
import path from 'path';
import postcss from 'postcss';
import { getReadingGrowth, getReadingScale } from '../utils/Theme';

// What Tailwind gives each size class: font size and line height in px.
const TAILWIND = { xs: [12, 16], sm: [14, 20], base: [16, 24], lg: [18, 28], xl: [20, 28], '2xl': [24, 32] };
const BREAKPOINTS = { md: 768, lg: 1024 };

// The classes each text of the search screen carried before it took its size from a ladder.
const REPLACED = {
  'fd-input': 'text-base',
  'fd-ref': 'text-xs',
  'fd-suggest-label': 'text-xs md:text-base',
  'fd-suggest': 'text-lg lg:text-xl',
  'fd-head': 'text-base md:text-lg',
  'fd-head-closed': 'text-xl md:text-2xl',
  'fd-result': 'text-sm md:text-base',
  'fd-hint': 'text-xs md:text-sm',
  'fd-hint-letter': 'text-lg',
  'fd-letter': 'text-lg md:text-2xl',
  'fd-option': 'text-lg md:text-xl',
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

const startOf = (rule) => {
  const media = rule.parent.type === 'atrule' && rule.parent.name === 'media' ? rule.parent.params : null;
  const from = media === null ? 0 : Number((media.match(/^\(min-width: (\d+)px\)$/) || [])[1]);
  if (Number.isNaN(from)) {
    throw new Error(`a media condition this test cannot read: ${media}`);
  }
  return from;
};

const stylesheet = postcss.parse(fs.readFileSync(path.join(__dirname, '..', 'index.css'), 'utf8'));

// Every rule that sets a size or line height of the search screen, with the width it starts at.
const rules = [];
// The factor the whole screen is multiplied by, per width.
const scales = [];
// The reading text on a large screen, to compare the subject index with.
const reading = [];
stylesheet.walkRules((rule) => {
  const declared = {};
  rule.walkDecls(/^--fd-(fs|lh)$/, (decl) => {
    declared[decl.prop] = toPx(decl.value);
  });
  if (Object.keys(declared).length) {
    rule.selectors.forEach((selector) => {
      const match = selector.trim().match(/^(\.large-screen )?\.(fd-[a-z-]+)$/);
      if (!match) {
        throw new Error(`a selector this test cannot read: ${selector}`);
      }
      rules.push({ ladder: match[2], large: Boolean(match[1]), from: startOf(rule), declared, order: rules.length });
    });
  }
  rule.walkDecls('--find-scale', (decl) => {
    scales.push({ selector: rule.selector, from: startOf(rule), value: decl.value });
  });
  if (rule.selectors.some((selector) => selector.trim() === '.large-screen .rl-main')) {
    rule.walkDecls(/^--rl-(fs|lh)$/, (decl) => {
      reading.push({ from: startOf(rule), prop: decl.prop, px: toPx(decl.value) });
    });
  }
});

const after = (ladder, width, largeScreen) => {
  const result = {};
  rules
    .filter((rule) => rule.ladder === ladder && width >= rule.from && (largeScreen || !rule.large))
    .sort((a, b) => (Number(a.large) - Number(b.large)) || (a.order - b.order))
    .forEach((rule) => Object.assign(result, rule.declared));
  return [result['--fd-fs'], result['--fd-lh']];
};

const source = fs.readFileSync(path.join(__dirname, '..', 'components', 'Magnify.js'), 'utf8');

// The declarations of the one rule that carries a selector, outside every media condition.
const declarationsOf = (selector) => {
  const found = [];
  stylesheet.walkRules((rule) => {
    if (rule.selectors.some((one) => one.trim() === selector)) {
      found.push(rule);
    }
  });
  const own = {};
  found.forEach((rule) => {
    if (startOf(rule) !== 0) {
      throw new Error(`${selector} was expected outside media conditions`);
    }
    rule.walkDecls((decl) => {
      if (decl.prop in own) {
        throw new Error(`${selector} sets ${decl.prop} twice`);
      }
      own[decl.prop] = decl.value;
    });
  });
  return own;
};

// The parts of a value such as a margin, split where no bracket is open.
const partsOf = (value) => {
  const parts = [];
  let depth = 0;
  let part = '';
  [...value].forEach((char) => {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0;
    if (char === ' ' && depth === 0) {
      if (part) {
        parts.push(part);
      }
      part = '';
    } else {
      part += char;
    }
  });
  return part ? [...parts, part] : parts;
};

// What a measure comes to in px on a screen multiplied by `scale`. `lineHeight` is the line of
// the title the measure belongs to; `stick` the line of an open entry where the stylesheet names
// one, and left out where it does not.
const measure = (value, { scale = 1, lineHeight, stick } = {}) => {
  const text = value
    .replace(/var\(--find-scale, 1\)/g, String(scale))
    .replace(/var\(--fd-lh\)/g, `${lineHeight}`)
    .replace(/var\(--fd-stick, ([\d.]+)rem\)/g, (all, rem) => String(stick === undefined ? parseFloat(rem) * 16 : stick))
    .replace(/([\d.]+)rem/g, (all, rem) => String(parseFloat(rem) * 16))
    .replace(/calc/g, '');
  const tokens = text.match(/[\d.]+|[()+\-*/]/g) || [];
  if (tokens.join('') !== text.replace(/\s+/g, '')) {
    throw new Error(`a measure this test cannot read: ${value}`);
  }
  let at = 0;
  const factor = () => {
    const token = tokens[at++];
    if (token === '(') {
      const inner = sum();
      at += 1;
      return inner;
    }
    return token === '-' ? -factor() : parseFloat(token);
  };
  const product = () => {
    let result = factor();
    while (tokens[at] === '*' || tokens[at] === '/') {
      result = tokens[at++] === '*' ? result * factor() : result / factor();
    }
    return result;
  };
  const sum = () => {
    let result = product();
    while (tokens[at] === '+' || tokens[at] === '-') {
      result = tokens[at++] === '+' ? result + product() : result - product();
    }
    return result;
  };
  const result = sum();
  if (at !== tokens.length || Number.isNaN(result)) {
    throw new Error(`a measure this test cannot read: ${value}`);
  }
  return result;
};

// The measures of the search screen that are not text, each with what the utility it replaced
// gave it in px.
const REPLACED_MEASURES = [
  ['.fd-bar', 'height', 40], // h-10
  ['.fd-head-row', 'height', 40], // h-10
  ['.fd-input', 'padding-top', 8], // p-2
  ['.fd-input', 'padding-bottom', 8],
  ['.fd-letter-stick', 'top', 44], // top-11
  ['.fd-hint-box', 'max-width', 672], // max-w-2xl
  ['.fd-icon', 'width', 16], // w-4 h-4
  ['.fd-icon', 'height', 16],
  ['.fd-icon-sm', 'width', 14], // w-3.5 h-3.5
  ['.fd-icon-sm', 'height', 14],
  ['.fd-bullet', 'width', 12], // w-3 h-3 mx-0.5
  ['.fd-bullet', 'height', 12],
  ['.fd-bullet', 'margin-left', 2],
  ['.fd-bullet', 'margin-right', 2],
  ['.fd-indent', 'padding-left', 20], // pl-5
  ['.fd-indent-wide', 'padding-left', 24], // pl-6
  ['[dir="rtl"] .fd-indent', 'padding-right', 20], // pr-5
  ['[dir="rtl"] .fd-indent-wide', 'padding-right', 24], // pr-6
];
// The scales a screen can be multiplied by beyond 1: the reader's steps, the large screen's step,
// and the two together.
const SCALES = [1.1, 1.15, 1.2, 1.3, 1.4, 1.5, 1.4 * 1.5];

const WIDTHS = [320, 360, 375, 414, 430, 599, 600, 601, 667, 767, 768, 800, 839, 840, 844, 932, 1023, 1024, 1100, 1279, 1280, 1440, 1920];
const LADDERS = Object.keys(REPLACED);

describe('search screen ladders', () => {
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

  it('leaves a large screen narrower than 600 px what it had', () => {
    LADDERS.forEach((ladder) => {
      WIDTHS.filter((width) => width < 600).forEach((width) => {
        expect([ladder, width, ...after(ladder, width, true)]).toEqual([ladder, width, ...before(ladder, width)]);
      });
    });
  });

  it('gives a large screen from 600 px the sizes that used to start at 768 px, and never a smaller one', () => {
    LADDERS.forEach((ladder) => {
      WIDTHS.filter((width) => width >= 600 && width < 840).forEach((width) => {
        expect([ladder, width, ...after(ladder, width, true)]).toEqual([ladder, width, ...before(ladder, Math.max(width, 768))]);
      });
    });
  });

  it('multiplies the whole screen by the step of the reading text from 840 px on a large screen only', () => {
    expect(scales).toEqual([
      { selector: '.find', from: 0, value: 'var(--reading-growth, 1)' },
      { selector: '.large-screen .find', from: 840, value: 'calc(var(--reading-growth, 1) * 1.4)' },
    ]);
    const size = (width) => reading.filter((entry) => entry.prop === '--rl-fs' && width >= entry.from).pop().px;
    expect(size(840) / size(839)).toBeCloseTo(1.4, 10);
  });

  it('keeps every text but the subject index at its own size under that step', () => {
    LADDERS.filter((ladder) => ladder !== 'fd-letter').forEach((ladder) => {
      WIDTHS.filter((width) => width >= 840).forEach((width) => {
        expect([ladder, width, ...after(ladder, width, true)]).toEqual([ladder, width, ...before(ladder, width)]);
      });
    });
  });

  it('shows the subject index at the size and line height of the reading text from 840 px', () => {
    const at = (prop, width) => reading.filter((entry) => entry.prop === prop && width >= entry.from).pop().px;
    WIDTHS.filter((width) => width >= 840).forEach((width) => {
      const [size, lineHeight] = after('fd-letter', width, true);
      expect(size * 1.4).toBeCloseTo(at('--rl-fs', width), 10);
      expect(lineHeight * 1.4).toBeCloseTo(at('--rl-lh', width), 10);
    });
  });

  it('leaves no text of the search screen outside the ladders', () => {
    expect(source.match(/\btext-(xs|sm|base|lg|xl|\dxl|\[(?:[\d.]|length:|calc\(|clamp\(|min\(|max\()[^\]]*\])/g)).toBeNull();
  });

  it('names the ladder of a text right after the class that applies it, in every place', () => {
    const applied = source.match(/(?<=[\s"'`])fd(?=[\s"'`])/g) || [];
    const named = [...source.matchAll(/(?<=[\s"'`])fd (fd-[a-z-]+)(?=[\s"'`])/g)].map((match) => match[1]);
    expect(applied.length).toBeGreaterThan(0);
    expect(named.length).toBe(applied.length);
    expect(named.filter((ladder) => !LADDERS.includes(ladder))).toEqual([]);
  });

  it('uses the classes the stylesheet defines, and all of them', () => {
    const used = [...new Set(source.match(/(?<![\w-])fd-[a-z]+(?:-[a-z]+)*/g))].sort();
    const defined = new Set();
    stylesheet.walkRules((rule) => {
      (rule.selector.match(/\.fd-[a-z]+(?:-[a-z]+)*/g) || []).forEach((name) => defined.add(name.slice(1)));
    });
    expect(used).toEqual([...defined].sort());
  });
});

describe('search screen measures', () => {
  it('are what the utilities gave at the normal size', () => {
    REPLACED_MEASURES.forEach(([selector, property, px]) => {
      // No line height changes the result at the normal size; two different ones show that.
      [24, 32].forEach((lineHeight) => {
        expect([selector, property, measure(declarationsOf(selector)[property], { scale: 1, lineHeight })]).toEqual([selector, property, px]);
      });
    });
  });

  it('grow when the screen is multiplied', () => {
    REPLACED_MEASURES.forEach(([selector, property, px]) => {
      SCALES.forEach((scale) => {
        expect(measure(declarationsOf(selector)[property], { scale, lineHeight: 24 })).toBeGreaterThan(px);
      });
    });
  });

  it('use nothing an older web view would drop', () => {
    const own = [];
    stylesheet.walkDecls((decl) => {
      if (/\.fd(-|\b)|\.find\b/.test(decl.parent.selector || '')) {
        own.push(`${decl.parent.selector} { ${decl.prop}: ${decl.value} }`);
      }
    });
    expect(own.length).toBeGreaterThan(50);
    expect(own.filter((declaration) => /\b(max|min|clamp)\(/.test(declaration))).toEqual([]);
  });

  it('leave a closed section and the verses title row the room around their title that they have at the normal size', () => {
    const titles = { '.fd-bar': 'fd-head-closed', '.fd-head-row': 'fd-head' };
    Object.entries(titles).forEach(([selector, ladder]) => {
      [[375, false], [812, false], [700, true], [1032, true]].forEach(([width, largeScreen]) => {
        const lineHeight = after(ladder, width, largeScreen)[1];
        [1, ...SCALES].forEach((scale) => {
          const height = measure(declarationsOf(selector).height, { scale, lineHeight });
          expect(height - lineHeight * scale).toBeCloseTo(40 - lineHeight, 10);
        });
      });
    });
  });

  it('keep the search box in the proportions of its text', () => {
    const [size, lineHeight] = after('fd-input', 375, false);
    const box = declarationsOf('.fd-input');
    [1, ...SCALES].forEach((scale) => {
      const height = measure(box['padding-top'], { scale }) + lineHeight * scale + measure(box['padding-bottom'], { scale });
      expect(height).toBeCloseTo(40 * scale, 10);
      expect(height / (size * scale)).toBeCloseTo(2.5, 10);
    });
    // The options panel opens under the box: the header's own padding, the box, and 2 px.
    const top = source.match(/top: `(calc\([^`]*\))`/)[1].replace(' + var(--app-safe-top) * 0.76', '');
    [1, ...SCALES].forEach((scale) => {
      expect(measure(top, { scale })).toBeCloseTo(0.3 * 16 + 40 * scale + 6 + 2, 10);
    });
  });

  it('stick an open sub-entry of the subject index under the line of its entry', () => {
    const sticks = [];
    stylesheet.walkDecls('--fd-stick', (decl) => {
      const own = {};
      decl.parent.walkDecls((each) => {
        own[each.prop] = each.value;
      });
      sticks.push({ selector: decl.parent.selector, from: startOf(decl.parent), same: own['--fd-stick'] === own['--fd-lh'] });
    });
    // Named only where the entry is set as the reading text; everywhere else the 1.75rem stands,
    // which is what `top-11` came to.
    expect(sticks).toEqual([{ selector: '.large-screen .fd-letter', from: 840, same: true }]);
    const top = declarationsOf('.fd-letter-stick').top;
    WIDTHS.filter((width) => width >= 840).forEach((width) => {
      const lineHeight = after('fd-letter', width, true)[1];
      [1.4, 1.4 * 1.5].forEach((scale) => {
        // The entry is one line with half a rem of padding above and below it.
        expect(measure(top, { scale, stick: lineHeight })).toBeCloseTo(lineHeight * scale + 16, 10);
      });
    });
  });
});

describe('the reference in the corner of a title result', () => {
  const reference = declarationsOf('.fd-title-ref');
  const twin = declarationsOf('.fd-title::before');

  it('takes its room in the first line, and the same room is kept free at the other end', () => {
    expect([reference.float, twin.float, twin.visibility, twin.content]).toEqual(['left', 'right', 'hidden', 'attr(data-ref)']);
    const [top, right, bottom, left] = partsOf(reference.margin);
    expect(partsOf(twin.margin)).toEqual([top, left, bottom, right]);
  });

  it('is copied at its own size', () => {
    WIDTHS.forEach((width) => {
      [false, true].forEach((largeScreen) => {
        const [size, lineHeight] = after('fd-ref', width, largeScreen);
        [1, ...SCALES].forEach((scale) => {
          expect(measure(twin['font-size'], { scale })).toBeCloseTo(size * scale, 10);
          expect(measure(twin['line-height'], { scale })).toBeCloseTo(lineHeight * scale, 10);
        });
      });
    });
  });

  it('is copied with the text it shows', () => {
    // Three places that have to say the same thing: what the row is known by, what the copy is
    // given, and what the reference shows.
    expect(source).toMatch(/const thekey = `\$\{result\.suraNumber\}:\$\{result\.titleNumber\}`;/);
    expect(source).toContain('data-ref={thekey}');
    expect(source).toContain('fd fd-ref fd-title-ref">{result.suraNumber}:{result.titleNumber}</span>');
  });
});

describe('the growth the search screen takes from the reader', () => {
  const LANGUAGES = ['tr', 'en', 'de', 'ru', 'fa', 'ta'];
  const OFFSETS = [-9, -3, -2, -1, 0, 1, 2, 3, 9, undefined, null, 'x', NaN];

  it('is the reader\'s size where that is larger than normal, and 1 where it is not', () => {
    LANGUAGES.forEach((lang) => {
      OFFSETS.forEach((offset) => {
        const scale = getReadingScale(lang, offset);
        expect([lang, offset, getReadingGrowth(lang, offset)]).toEqual([lang, offset, scale > 1 ? scale : 1]);
      });
    });
    expect(getReadingGrowth('fa', -2)).toBe(1);
    expect(getReadingGrowth('tr', 3)).toBe(1.5);
  });

  it('reaches the stylesheet under the name the search screen reads', () => {
    const root = fs.readFileSync(path.join(__dirname, '..', 'pages', 'Root.js'), 'utf8');
    expect(root).toContain("'--reading-growth': getReadingGrowth(lang, readingSizeOffset),");
  });
});
