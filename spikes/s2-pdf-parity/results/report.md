# S2 compare report

PDFKit: Version 15.8.2 (Build 24H232)  |  pdf.js 6.5.438  |  render scale 2

## Per book / case

Edge deltas in pt, display space; `x` = max of left/right edge delta per quote line, `y` = max of top/bottom; glyph = exact pdf.js glyph geometry, textlayer = stock TextLayer emulation.

| case | pages | box match | quotes found K/J | glyph x p50/p95/max | glyph y p50/p95/max | glyph centre-y max | textlayer x p95/max | PDFKit charBounds x p95/max | render shift px | ink offset max pt |
|---|---|---|---|---|---|---|---|---|---|---|
| sicp | 8 | yes | 24/24 of 24 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 1.88 / 4.65 | 61.86 / 83.19 | [-1, 0], [0, 0] | 0.18 |
| thinkpython | 8 | yes | 24/24 of 24 | 0.00 / 0.00 / 0.00 | 0.41 / 3.59 / 3.59 | 1.60 | 2.39 / 3.06 | 103.74 / 115.54 | [0, 0] | 0.18 |
| mcs | 8 | yes | 24/24 of 24 | 0.00 / 0.00 / 37.50 | 0.00 / 8.05 / 8.13 | 4.03 | 3.20 / 37.50 | 67.98 / 150.45 | [0, 0] | 0.17 |
| attention | 8 | yes | 23/24 of 24 | 0.00 / 0.00 / 0.00 | 0.00 / 0.78 / 0.92 | 0.46 | 2.48 / 2.53 | 150.51 / 199.75 | [0, 0] | 0.17 |
| openstax-calc1 | 8 | yes | 21/24 of 24 | 0.00 / 1.56 / 1.97 | 0.00 / 5.04 / 9.39 | 2.52 | 10.66 / 45.59 | 108.71 / 253.24 | [0, 0] | 0.18 |
| synthetic plain-letter | 1 | yes | 5/5 of 5 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 0.86 / 0.88 | 39.93 / 41.85 | [0, 0] | 0.17 |
| synthetic cropbox-inset | 1 | yes | 5/5 of 5 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 2.70 / 2.78 | 28.40 / 32.23 | [0, 0] | 0.13 |
| synthetic mediabox-neg-origin | 1 | yes | 5/5 of 5 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 2.28 / 2.42 | 36.68 / 37.79 | [0, 0] | 0.17 |
| synthetic landscape | 1 | yes | 5/5 of 5 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 2.28 / 2.36 | 29.04 / 31.33 | [0, 0] | 0.17 |
| synthetic odd-size | 1 | yes | 5/5 of 5 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 2.14 / 2.30 | 54.67 / 58.76 | [0, 0] | 8.81 |
| synthetic rotate90 | 1 | yes | 5/5 of 5 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 3.00 / 3.28 | 564.22 / 564.22 | [0, 0] | 0.17 |
| synthetic rotate180 | 1 | yes | 5/5 of 5 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 0.82 / 0.88 | nan / nan | [0, 0] | 0.17 |
| synthetic rotate270 | 1 | yes | 5/5 of 5 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 3.02 / 3.30 | nan / nan | [0, 0] | 0.17 |
| synthetic rotate90-cropbox-neg-origin | 1 | yes | 5/5 of 5 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 1.92 / 2.07 | nan / nan | [0, 0] | 0.17 |
| synthetic rotate270-landscape-cropbox | 1 | yes | 5/5 of 5 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 2.29 / 2.51 | nan / nan | [0, 0] | 0.09 |
| synthetic cropbox-exceeds-mediabox | 1 | yes | 5/5 of 5 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 1.99 / 2.07 | 54.67 / 58.76 | [0, 0] | 0.07 |
| synthetic ligatures-hyphens | 1 | yes | 5/5 of 5 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 3.27 / 3.27 | 78.79 / 82.97 | [0, 0] | 0.16 |
| synthetic two-column-justified | 1 | yes | 3/3 of 3 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 0.00 | 3.34 / 3.55 | 145.82 / 145.82 | [0, 0] | 0.02 |

**All quotes:** glyph x p50/p95/max = 0.00 / 0.00 / 37.50 pt; y = 0.00 / 3.59 / 9.39 pt; centre-y max 4.03; textlayer x p50/p95/max = 0.77 / 3.26 / 45.59 pt; PDFKit characterBounds vs pdf.js glyph x p50/p95/max = 18.89 / 145.26 / 564.22 pt

- glyph x: share of quotes within 1 pt = 96.6% (n=179), within 0.1 pt = 96.1%
- glyph y: share of quotes within 1 pt = 92.2% (n=179), within 0.1 pt = 85.5%
- textlayer x: share of quotes within 1 pt = 62.6% (n=179), within 0.1 pt = 30.7%
- charBounds x: share of quotes within 1 pt = 11.9% (n=151), within 0.1 pt = 0.0%

## By quote category

| cat | n | found K | found J | K level nospace | J level nospace | PDFKit findString hit | segment-count / visual-line mismatch | glyph x p95/max | glyph y p95/max |
|---|---|---|---|---|---|---|---|---|---|
| column | 1 | 1 | 1 | 0 | 0 | 1 | 0 / 0 | 0.00 / 0.00 | 0.00 / 0.00 |
| hyphen | 20 | 20 | 20 | 0 | 0 | 0 | 0 / 0 | 0.00 / 0.00 | 8.06 / 8.13 |
| ligature | 36 | 36 | 36 | 0 | 0 | 36 | 0 / 0 | 0.00 / 37.50 | 0.00 / 0.43 |
| line | 41 | 39 | 41 | 3 | 2 | 32 | 1 / 0 | 0.00 / 0.00 | 0.20 / 0.78 |
| math | 18 | 17 | 18 | 9 | 7 | 9 | 2 / 0 | 0.71 / 1.97 | 5.91 / 9.39 |
| sentence | 50 | 49 | 50 | 6 | 2 | 36 | 2 / 0 | 1.22 / 1.56 | 1.13 / 8.05 |
| word | 17 | 17 | 17 | 0 | 0 | 17 | 0 / 0 | 0.00 / 0.00 | 0.00 / 0.00 |

## Page boxes

| book | page | rot K/J | PDFKit media | PDFKit crop | pdf.js view | display K | display J | PDFKit transform(for:) vs manual |
|---|---|---|---|---|---|---|---|---|
| synthetic | 0 | 0/0 | [0, 0, 612, 792] | [0, 0, 612, 792] | [0, 0, 612, 792] | [612, 792] | [612, 792] | 0 |
| synthetic | 1 | 0/0 | [0, 0, 612, 792] | [72, 90, 540, 720] | [72, 90, 540, 720] | [468, 630] | [468, 630] | 0 |
| synthetic | 2 | 0/0 | [-100, -200, 512, 592] | [-100, -200, 512, 592] | [-100, -200, 512, 592] | [612, 792] | [612, 792] | 0 |
| synthetic | 3 | 0/0 | [0, 0, 792, 612] | [0, 0, 792, 612] | [0, 0, 792, 612] | [792, 612] | [792, 612] | 0 |
| synthetic | 4 | 0/0 | [0, 0, 333.33, 500.5] | [0, 0, 333.33, 500.5] | [0, 0, 333.33, 500.5] | [333.33, 500.5] | [333.33, 500.5] | 0 |
| synthetic | 5 | 90/90 | [0, 0, 612, 792] | [0, 0, 612, 792] | [0, 0, 612, 792] | [792, 612] | [792, 612] | 0 |
| synthetic | 6 | 180/180 | [0, 0, 612, 792] | [0, 0, 612, 792] | [0, 0, 612, 792] | [612, 792] | [612, 792] | 0 |
| synthetic | 7 | 270/270 | [0, 0, 612, 792] | [0, 0, 612, 792] | [0, 0, 612, 792] | [792, 612] | [792, 612] | 0 |
| synthetic | 8 | 90/90 | [-50, -50, 562, 742] | [0, 20, 500, 700] | [0, 20, 500, 700] | [680, 500] | [680, 500] | 0 |
| synthetic | 9 | 270/270 | [0, 0, 792, 612] | [36, 30, 750, 580] | [36, 30, 750, 580] | [550, 714] | [550, 714] | 0 |
| synthetic | 10 | 0/0 | [0, 0, 400, 500] | [0, 0, 400, 500] | [0, 0, 400, 500] | [400, 500] | [400, 500] | 0 |
| synthetic | 11 | 0/0 | [0, 0, 612, 792] | [0, 0, 612, 792] | [0, 0, 612, 792] | [612, 792] | [612, 792] | 0 |
| synthetic | 12 | 0/0 | [0, 0, 612, 792] | [0, 0, 612, 792] | [0, 0, 612, 792] | [612, 792] | [612, 792] | 0 |

Book pages not listed: all 40 matched exactly.

## Ink (PencilKit PNG) check

53 pages; underline strokes located: 157; max centre-line offset 0.18 pt, max end offset beyond pen cap 8.81 pt; marker top-left on all pages: True; pages over 0.75 pt: [('synthetic', 4)]

## Quote mismatches (found by one engine only, line count differs, or > 1 pt)

- thinkpython p44 q027 [math] `>>> print(cat)` found K/J=True/True segments=(1, 1) dx=0.0 dcy=1.6 K=[[129.6, 245.201, 202.812, 257.137]] J=[[129.6, 245.58, 202.812, 253.55]]
- thinkpython p70 q030 [math] `if n == 0:` found K/J=True/True segments=(1, 1) dx=0.0 dcy=1.6 K=[[150.516, 206.878, 202.813, 218.814]] J=[[150.516, 207.257, 202.813, 215.227]]
- thinkpython p95 q034 [math] `>>> fruit[3:]` found K/J=True/True segments=(1, 1) dx=0.0 dcy=1.6 K=[[86.4, 99.825, 154.383, 111.761]] J=[[86.4, 100.204, 154.383, 108.174]]
- thinkpython p147 q039 [math] `>>> t = [1, 2, 3]` found K/J=True/True segments=(1, 1) dx=0.0 dcy=1.6 K=[[86.4, 574.992, 175.294, 586.928]] J=[[86.4, 575.371, 175.294, 583.341]]
- thinkpython p172 q042 [math] `box.width = box.width + 50` found K/J=True/True segments=(1, 1) dx=0.0 dcy=1.6 K=[[129.6, 151.609, 265.558, 163.545]] J=[[129.6, 151.988, 265.558, 159.958]]
- mcs p303 q054 [ligature] `Infinite Sets` found K/J=True/True segments=(1, 1) dx=37.5 dcy=0.0 K=[[169.586, 101.876, 245.683, 109.597]] J=[[207.083, 101.876, 249.171, 109.597]]
- mcs p413 q057 [hyphen] `simple expression in` found K/J=True/True segments=(2, 2) dx=0.0 dcy=3.73 K=[[458.28, 248.719, 522, 267.122], [162, 262.269, 191.585, 280.672]] J=[[458.28, 249.319, 522, 259.071], [162, 262.869, 191.585, 272.621]]
- mcs p413 q059 [sentence] `terms of n and p for a square root of n. Hint: Write p as p ` found K/J=True/True segments=(2, 2) dx=0.0 dcy=4.03 K=[[194.498, 262.269, 522, 280.672], [162, 275.992, 276.644, 286.17]] J=[[194.498, 262.269, 522, 272.621], [162, 276.418, 276.644, 286.17]]
- mcs p743 q067 [hyphen] `of generating functions,` found K/J=True/True segments=(2, 2) dx=0.0 dcy=3.77 K=[[473.446, 576.911, 522.002, 595.395], [162, 591.06, 222.044, 600.812]] J=[[473.446, 577.511, 522.002, 587.263], [162, 591.06, 222.044, 600.812]]
- attention p4 q079 [math] `∈Rdmodel×dk, W K` found K/J=False/True segments=None dx=None dcy=None K=None J=[[306.227, 204.463, 377.316, 215.46]]
- openstax-calc1 p69 q097 [sentence] `angle measures between degrees and radians. 1.3.2 Recognize ` found K/J=False/True segments=None dx=None dcy=None K=None J=[[165.251, 117.031, 363.202, 127.644], [102.75, 130.806, 232.292, 141.419]]
- openstax-calc1 p69 q098 [line] `1.3.1 Convert angle measures between degrees and radians.` found K/J=False/True segments=None dx=None dcy=None K=None J=[[102.75, 117.031, 363.202, 127.644]]
- openstax-calc1 p344 q105 [math] `⎠= bg(x)g'(x)lnb` found K/J=True/True segments=(1, 1) dx=1.97 dcy=2.52 K=[[139.472, 51.828, 209.089, 77.433]] J=[[137.498, 56.868, 209.089, 77.433]]
- openstax-calc1 p344 q106 [sentence] `of the tangent line to a curve measures the instantaneous ra` found K/J=True/True segments=(2, 2) dx=1.17 dcy=0.31 K=[[140.311, 177.26, 540, 187.909], [102, 187.027, 173.963, 201.687]] J=[[141.486, 177.391, 540, 187.912], [102, 188.791, 173.963, 199.312]]
- openstax-calc1 p527 q112 [sentence] `here are worth discussing. First, note that taking the limit` found K/J=True/True segments=(2, 2) dx=1.26 dcy=0.0 K=[[133.213, 107.941, 539.96, 118.457], [72, 117.599, 142.371, 132.259]] J=[[134.477, 107.939, 539.96, 118.46], [72, 117.599, 142.371, 132.259]]
- openstax-calc1 p620 q115 [sentence] `following exercises, evaluate each integral in terms of an i` found K/J=True/True segments=(2, 2) dx=1.56 dcy=0.0 K=[[96.161, 85.942, 296.975, 96.458], [72, 97.342, 175.056, 107.858]] J=[[97.718, 85.94, 296.975, 96.461], [72, 97.34, 175.056, 107.861]]
- openstax-calc1 p711 q118 [sentence] `in the numerator, m1 x1 + m2 x2, is called the first` found K/J=True/True segments=(2, 1) dx=1.26 dcy=0.0 K=[[131.112, 258.41, 261.1, 274.884], [268.917, 258.41, 332.276, 274.884]] J=[[132.368, 258.41, 332.275, 274.884]]
- openstax-calc1 p711 q119 [line] `Figure 6.63 The center of mass x- is the balance point of` found K/J=False/True segments=None dx=None dcy=None K=None J=[[189, 90.75, 410.193, 108.43]]

## PDFKit findString (normalized quote, no options)

hits 131/183; misses by category: {'hyphen': 20, 'sentence': 13, 'line': 8, 'math': 8}

- sicp p255 [hyphen] quote `the "symbols" of` page text `'the “sym-\nbols” of'`
- sicp p348 [hyphen] quote `table (possibly empty)` page text `'table (pos-\nsibly empty)'`
- sicp p441 [hyphen] quote `proceed concurrently.` page text `'proceed concur-\nrently.'`
- sicp p533 [hyphen] quote `the evaluator because` page text `'the evalua-\ntor because'`
- sicp p533 [sentence] quote `evaluation of cond in this way simplifies the eval` page text `'evaluation of cond in this way simplifies the evalua-\ntor be'`
- sicp p626 [hyphen] quote `same general framework` page text `'same gen-\neral framework'`
- sicp p626 [sentence] quote `it convenient to describe the language in terms of` page text `'it convenient to describe the language in terms of the same '`
- sicp p719 [hyphen] quote `recursive computations need` page text `'recursive com-\nputations need'`
- thinkpython p19 [line] quote `A more complicated example . . . . . . . . . . . .` page text `'A more complicated example . . . . . . . . . . . . . . . . .'`
- thinkpython p19 [line] quote `The init method . . . . . . . . . . . . . . . . . ` page text `'The init method . . . . . . . . . . . . . . . . . . . . . . '`
- thinkpython p95 [hyphen] quote `string, represented by` page text `'string, repre-\nsented by'`
- thinkpython p95 [sentence] quote `first index is greater than or equal to the second` page text `'first index is greater than or equal to the second the resul'`
- thinkpython p121 [hyphen] quote `the cumulative sum;` page text `'the cumu-\nlative sum;'`
- thinkpython p198 [hyphen] quote `It modifies both` page text `'It modi-\nfies both'`
- thinkpython p198 [sentence] quote `two arguments, a Hand object and the number of car` page text `'two arguments, a Hand object and the number of cards to deal'`
- mcs p83 [line] quote `"mcs" - 2018/6/6 - 13:43 - page 76 - #84` page text `'“mcs” — 2018/6/6 — 13:43 — page 76 — #84'`
- mcs p193 [hyphen] quote `not guarantee that` page text `'not guaran-\ntee that'`
- mcs p303 [hyphen] quote `say converged "most` page text `'say con-\nverged “most'`
- mcs p413 [hyphen] quote `simple expression in` page text `'simple expres-\nsion in'`
- mcs p413 [sentence] quote `terms of n and p for a square root of n. Hint: Wri` page text `'terms of nand pfor a square root of n. Hint: Write pas pD4kC'`
- mcs p523 [sentence] quote `is another property closely related to colorabilit` page text `'is another property closely related to colorability. If a gr'`
- mcs p523 [line] quote `"mcs" - 2018/6/6 - 13:43 - page 516 - #524` page text `'“mcs” — 2018/6/6 — 13:43 — page 516 — #524'`
- mcs p633 [hyphen] quote `Stirling's Formula provides` page text `'Stirling’s For-\nmula provides'`
- mcs p633 [line] quote `"mcs" - 2018/6/6 - 13:43 - page 626 - #634` page text `'“mcs” — 2018/6/6 — 13:43 — page 626 — #634'`
- mcs p743 [hyphen] quote `of generating functions,` page text `'of generat-\ning functions,'`

findString rects vs selection(for: NSRange) rects: x max 206.581 pt

## Text extraction differences (PDFKit page.string vs pdf.js textContent)

| book | page | similarity (space-free normalized) | diff ops | K lig/PUA/FFFD/CR/LF/eol- | J lig/PUA/FFFD/CR/LF/eol- | sample diffs (K -> J) |
|---|---|---|---|---|---|---|
| sicp | 70 | 1.0 | 0 | 0/0/0/0/29/0 | 0/0/0/0/28/0 |  |
| sicp | 162 | 1.0 | 0 | 0/5/0/0/24/0 | 0/5/0/0/22/0 |  |
| sicp | 255 | 0.9988 | 1 | 3/3/0/0/25/2 | 0/3/0/0/25/2 | replace `'-'`->`'\x00'` |
| sicp | 348 | 1.0 | 0 | 0/6/0/0/29/6 | 0/6/0/0/29/6 |  |
| sicp | 441 | 1.0 | 0 | 1/0/0/0/25/4 | 0/0/0/0/25/4 |  |
| sicp | 533 | 1.0 | 0 | 0/1/0/0/31/3 | 0/1/0/0/30/3 |  |
| sicp | 626 | 1.0 | 0 | 0/4/0/0/27/9 | 0/4/0/0/27/9 |  |
| sicp | 719 | 0.9966 | 4 | 0/2/0/0/26/5 | 0/2/0/0/26/5 | replace `'-'`->`'\x00'`; replace `'-'`->`'\x00'`; replace `'-'`->`'\x00'` |
| thinkpython | 19 | 0.9671 | 15 | 0/0/0/0/30/0 | 0/0/0/0/30/0 | delete `'18.218.318.418.518.618.718.818'`->`''`; insert `''`->`'18.2'`; insert `''`->`'18.3'` |
| thinkpython | 44 | 0.9706 | 6 | 0/0/0/0/45/0 | 0/0/0/0/44/0 | delete `'__main__'`->`''`; delete `"'Bingtiddle'"`->`''`; delete `'cat_twice'`->`''` |
| thinkpython | 70 | 1.0 | 0 | 0/0/0/0/29/0 | 0/0/0/0/29/0 |  |
| thinkpython | 95 | 1.0 | 0 | 0/0/0/0/37/1 | 0/0/0/0/37/1 |  |
| thinkpython | 121 | 1.0 | 0 | 0/0/0/0/38/2 | 0/0/0/0/38/2 |  |
| thinkpython | 147 | 0.9995 | 2 | 0/0/0/0/41/0 | 0/0/0/0/41/0 | delete `'3'`->`''`; insert `''`->`'3'` |
| thinkpython | 172 | 1.0 | 0 | 0/0/0/0/41/0 | 0/0/0/0/41/0 |  |
| thinkpython | 198 | 1.0 | 0 | 0/0/0/0/38/5 | 0/0/0/0/38/5 |  |
| mcs | 83 | 0.9957 | 8 | 0/0/0/0/30/0 | 0/0/0/0/30/0 | insert `''`->`'\x00'`; insert `''`->`'\x01\x01\x01'`; insert `''`->`'\x00'` |
| mcs | 193 | 0.9975 | 9 | 0/0/0/0/38/1 | 0/0/0/0/35/1 | insert `''`->`'\x0f'`; insert `''`->`'\x00'`; insert `''`->`'\x00'` |
| mcs | 303 | 0.9994 | 2 | 0/0/0/0/31/3 | 0/0/0/0/32/3 | insert `''`->`'\x15'`; insert `''`->`'\x04'` |
| mcs | 413 | 0.9894 | 18 | 0/0/0/0/36/1 | 0/0/0/0/44/1 | insert `''`->`'\x00'`; insert `''`->`'\x11'`; insert `''`->`'\x00'` |
| mcs | 523 | 0.9895 | 5 | 0/0/0/0/26/0 | 0/0/0/0/24/0 | insert `''`->`'red'`; insert `''`->`'g'`; replace `'d'`->`'enblue'` |
| mcs | 633 | 0.9875 | 29 | 0/0/0/0/59/1 | 0/0/0/0/52/1 | insert `''`->`'\x0f'`; insert `''`->`'\x19'`; insert `''`->`'\x10'` |
| mcs | 743 | 0.9624 | 34 | 0/0/0/0/52/2 | 0/0/0/0/48/2 | insert `''`->`'\x01\x01\x01'`; insert `''`->`'\x01\x01\x01\x00'`; insert `''`->`'\x00'` |
| mcs | 853 | 1.0 | 0 | 0/0/0/0/36/4 | 0/0/0/0/36/4 |  |
| attention | 1 | 1.0 | 0 | 0/0/0/0/49/3 | 0/0/0/0/49/3 |  |
| attention | 2 | 1.0 | 0 | 0/0/0/0/22/1 | 0/0/0/0/22/1 |  |
| attention | 4 | 0.9933 | 2 | 0/0/0/0/51/1 | 0/0/0/0/48/1 | delete `'andWO∈Rhdv×dmodel.'`->`''`; insert `''`->`'andWO∈Rhdv×dmodel.'` |
| attention | 5 | 1.0 | 0 | 0/0/0/0/47/1 | 0/0/0/0/46/1 |  |
| attention | 7 | 1.0 | 0 | 0/0/0/0/46/0 | 0/0/0/0/45/0 |  |
| attention | 8 | 0.9859 | 13 | 0/0/0/0/54/0 | 0/0/0/0/53/0 | delete `'steps'`->`''`; insert `''`->`'sstep'`; delete `'4128128163232321616'`->`''` |
| attention | 10 | 0.9925 | 2 | 0/0/0/0/44/4 | 0/0/0/0/44/4 | delete `'arXiv:1308.0850,2013.'`->`''`; insert `''`->`'arXiv:1308.0850,2013.'` |
| attention | 11 | 1.0 | 0 | 0/0/0/0/42/1 | 0/0/0/0/42/1 |  |
| openstax-calc1 | 69 | 0.9681 | 7 | 0/0/0/0/22/0 | 0/0/0/0/22/0 | delete `'62Chapter1\|FunctionsandGraphs'`->`''`; delete `'1.3.21.3.31.3.41.3.5'`->`''`; insert `''`->`'1.3.2'` |
| openstax-calc1 | 161 | 0.6352 | 10 | 0/0/0/0/65/0 | 0/0/0/0/64/0 | delete `'154Chapter2\|Limits'`->`''`; delete `'tabletoevaluatethelimits.Round'`->`''`; delete `'.-0.01b.0.01f'`->`''` |
| openstax-calc1 | 252 | 0.9703 | 8 | 0/0/0/0/71/0 | 0/0/0/0/68/0 | delete `'Chapter3\|Derivatives245'`->`''`; insert `''`->`'"(x)=limh→0f'`; delete `'f"(x)=limh→0'`->`''` |
| openstax-calc1 | 344 | 0.9862 | 4 | 0/0/0/0/46/0 | 0/0/0/0/49/0 | delete `'Chapter3\|Derivatives337'`->`''`; insert `''`->`'vave='`; delete `'vave='`->`''` |
| openstax-calc1 | 436 | 0.9578 | 8 | 0/0/0/0/41/0 | 0/0/0/0/45/0 | delete `'Chapter4\|ApplicationsofDerivat'`->`''`; insert `''`->`'lim'`; delete `'lim'`->`''` |
| openstax-calc1 | 527 | 0.98 | 25 | 0/0/0/0/72/0 | 0/0/0/0/94/0 | delete `'520Chapter5\|Integration'`->`''`; delete `'*⎫'`->`''`; insert `''`->`'*⎫'` |
| openstax-calc1 | 620 | 0.8899 | 32 | 0/0/0/0/99/0 | 0/0/0/0/126/0 | delete `'Chapter5\|Integration6133/21-x2'`->`''`; insert `''`->`'3/2'`; replace `'/'`->`'-x'` |
| openstax-calc1 | 711 | 0.9448 | 17 | 0/0/0/0/53/0 | 0/0/0/0/49/0 | delete `'704Chapter6\|ApplicationsofInte'`->`''`; replace `'thesystem.'`->`'-'`; insert `''`->`'thesystem.'` |
| synthetic | 0 | 1.0 | 0 | 1/0/0/0/7/0 | 0/0/0/0/5/0 |  |
| synthetic | 1 | 1.0 | 0 | 1/0/0/0/10/0 | 0/0/0/0/8/0 |  |
| synthetic | 2 | 1.0 | 0 | 1/0/0/0/8/0 | 0/0/0/0/6/0 |  |
| synthetic | 3 | 1.0 | 0 | 1/0/0/0/5/0 | 0/0/0/0/3/0 |  |
| synthetic | 4 | 1.0 | 0 | 1/0/0/0/13/0 | 0/0/0/0/11/0 |  |
| synthetic | 5 | 1.0 | 0 | 1/0/0/0/5/0 | 0/0/0/0/3/0 |  |
| synthetic | 6 | 1.0 | 0 | 1/0/0/0/7/0 | 0/0/0/0/5/0 |  |
| synthetic | 7 | 1.0 | 0 | 1/0/0/0/5/0 | 0/0/0/0/3/0 |  |
| synthetic | 8 | 1.0 | 0 | 1/0/0/0/7/0 | 0/0/0/0/5/0 |  |
| synthetic | 9 | 1.0 | 0 | 1/0/0/0/9/0 | 0/0/0/0/7/0 |  |
| synthetic | 10 | 1.0 | 0 | 1/0/0/0/12/0 | 0/0/0/0/10/0 |  |
| synthetic | 11 | 1.0 | 0 | 11/0/0/0/9/4 | 0/0/0/0/7/4 |  |
| synthetic | 12 | 1.0 | 0 | 0/0/0/0/49/0 | 0/0/0/0/48/0 |  |

Match levels (PDFKit, pdf.js): {('collapsed', 'collapsed'): 161, ('nospace', 'collapsed'): 8, (None, 'nospace'): 1, (None, 'collapsed'): 3, ('nospace', 'nospace'): 10}

## Images

- out/compare/img/mcs-p0303-q054.png
- out/compare/img/mcs-p0413-q059.png
- out/compare/img/mcs-p0743-q067.png
- out/compare/img/mcs-p0413-q057.png
- out/compare/img/openstax-calc1-p0344-q105.png
- out/compare/img/thinkpython-p0147-q039.png
- out/compare/img/thinkpython-p0095-q034.png
- out/compare/img/thinkpython-p0044-q027.png
- out/compare/img/synthetic-p0000-q122.png
- out/compare/img/synthetic-p0001-q127.png
- out/compare/img/synthetic-p0002-q132.png
- out/compare/img/synthetic-p0003-q137.png
- out/compare/img/synthetic-p0004-q142.png
- out/compare/img/synthetic-p0005-q146.png
- out/compare/img/synthetic-p0005-q149.png
- out/compare/img/synthetic-p0006-q152.png
- out/compare/img/synthetic-p0007-q157.png
- out/compare/img/synthetic-p0008-q161.png
- out/compare/img/synthetic-p0008-q164.png
- out/compare/img/synthetic-p0009-q167.png
- out/compare/img/synthetic-p0010-q172.png
- out/compare/img/synthetic-p0011-q179.png
- out/compare/img/synthetic-p0012-q182.png
- out/compare/img/page-synthetic-p0000-ink-over-pdfjs.png
- out/compare/img/page-synthetic-p0001-ink-over-pdfjs.png
- out/compare/img/page-synthetic-p0002-ink-over-pdfjs.png
- out/compare/img/page-synthetic-p0003-ink-over-pdfjs.png
- out/compare/img/page-synthetic-p0004-ink-over-pdfjs.png
- out/compare/img/page-synthetic-p0005-ink-over-pdfjs.png
- out/compare/img/page-synthetic-p0006-ink-over-pdfjs.png
- out/compare/img/page-synthetic-p0007-ink-over-pdfjs.png
- out/compare/img/page-synthetic-p0008-ink-over-pdfjs.png
- out/compare/img/page-synthetic-p0009-ink-over-pdfjs.png
- out/compare/img/page-synthetic-p0010-ink-over-pdfjs.png
- out/compare/img/page-synthetic-p0011-ink-over-pdfjs.png
- out/compare/img/page-synthetic-p0012-ink-over-pdfjs.png
