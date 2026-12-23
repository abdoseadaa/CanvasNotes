// Drawings and recipes for the background patterns (tools/make-patterns.mjs).
//
// ART holds the larger drawings, each in a 100 x 100 box: [tag, attributes].
// Names in a recipe that aren't in ART are Lucide icons (ISC license).

const p = (d) => ['path', { d }];
const c = (cx, cy, r) => ['circle', { cx, cy, r }];
const e = (cx, cy, rx, ry) => ['ellipse', { cx, cy, rx, ry }];
const r = (x, y, width, height, rx = 0) => ['rect', { x, y, width, height, rx }];

export const ART = {
  // ---------- writing ----------
  typewriter: [
    p('M26 44V12h42l8 8v24'), p('M68 12v8h8'), p('M34 24h22M34 32h34'),
    r(14, 42, 72, 9, 4), c(9, 46, 4), c(91, 46, 4),
    p('M20 51h60l10 32a5 5 0 0 1-5 6H15a5 5 0 0 1-5-6z'),
    c(30, 62, 3), c(43, 62, 3), c(57, 62, 3), c(70, 62, 3), c(26, 72, 3), c(42, 72, 3), c(58, 72, 3), c(74, 72, 3), p('M34 82h32'),
  ],
  notebook: [
    p('M24 8h54a6 6 0 0 1 6 6v72a6 6 0 0 1-6 6H24a6 6 0 0 1-6-6V14a6 6 0 0 1 6-6z'), p('M32 8v84'),
    p('M12 20h12M12 34h12M12 48h12M12 62h12M12 76h12'), r(42, 20, 32, 16, 3), p('M48 28h20M42 50h32M42 60h32M42 70h18'),
  ],
  inkwell: [
    p('M24 58h36v-8H24zM20 90h44a6 6 0 0 0 6-6V72c0-8-8-10-10-14H24c-2 4-10 6-10 14v12a6 6 0 0 0 6 6z'), p('M24 76c6-4 10 4 17 0s12 3 18 0'),
    p('M42 50C44 34 56 12 90 6c0 20-14 36-42 42'), p('M42 50C54 34 66 22 80 14M56 32l-4-10M66 24l-2-10M60 40l14-4M70 31l12-5'),
  ],
  books: [
    r(12, 74, 72, 14, 3), p('M24 74v14M74 74v14M34 81h30'), r(20, 58, 66, 16, 3), p('M30 58v16M78 58v16'), r(14, 44, 60, 14, 3), p('M26 44v14M64 44v14M36 51h18'),
    p('M38 44V28h24v10a6 6 0 0 1-6 6zM62 31h6a5 5 0 0 1 0 10h-7M44 22c-3-4 3-6 0-11M54 22c-3-4 3-6 0-11'),
  ],
  openbook: [
    p('M50 28C40 18 22 16 8 20v56c14-4 32-2 42 8 10-10 28-12 42-8V20c-14-4-32-2-42 8zM50 28v56'),
    p('M17 32c8-2 17 0 24 5M17 44c8-2 17 0 24 5M17 56c8-2 17 0 24 5M83 32c-8-2-17 0-24 5M83 44c-8-2-17 0-24 5M83 56c-8-2-17 0-24 5'),
  ],
  teapot: [
    p('M26 42h48c10 14 8 34-6 42H32c-14-8-16-28-6-42zM32 42c4-12 32-12 36 0M50 32a5 5 0 1 0 0-10 5 5 0 0 0 0 10z'),
    p('M77 50c14-6 20 4 14 12-3 5-9 8-14 9M23 54C12 54 14 40 4 38c2 14 4 30 18 34'), p('M42 58c4-6 12-6 16 0-2 8-6 12-8 12s-6-4-8-12zM50 70v6'),
  ],
  pancakes: [
    e(50, 80, 44, 11), p('M20 66v8c0 10 60 10 60 0v-8M20 54v10c0 10 60 10 60 0V54M20 42v10c0 10 60 10 60 0V42'), e(50, 42, 30, 10),
    p('M40 32l12-4 10 5-12 5zM40 32v5l10 6v-5M62 33v5l-12 5M30 47c0 6-1 12 2 14s4-4 4-11M66 49c0 8 0 18 3 20s4-8 4-22'),
  ],
  plant: [
    p('M28 62h44l-6 30H34zM24 54h52v8H24z'), p('M50 54V30M50 40C34 42 24 34 22 20c16-2 26 6 28 20zM50 32C48 16 56 8 70 4c4 14-4 26-20 28zM50 48c4-12 16-16 30-12-4 12-16 16-30 12zM30 26l20 14M64 12L50 32M70 40l-20 8'),
  ],
  monstera: [
    p('M50 94V30'), p('M50 78C30 82 12 70 10 52l14-2-15-8c1-8 4-14 8-18l14 10-7-18c6-5 14-8 22-9l2 16 6-17c22 2 38 18 38 38l-16 0 14 8c-2 8-6 14-11 18l-13-8 5 13c-6 3-14 3-21 1z'), p('M50 62L34 52M50 62l18-10M50 46L38 36M50 46l14-10'),
  ],
  tulip: [
    p('M50 92V46M32 12c6 0 12 6 18 14 6-8 12-14 18-14 6 18 2 34-18 34S26 30 32 12zM50 26c-6 8-6 14 0 20M50 26c6 8 6 14 0 20'), p('M50 84C34 84 24 72 22 56c14 2 26 12 28 28zM50 76c2-14 12-22 26-24-2 14-12 24-26 24z'),
  ],
  daisy: [
    c(50, 36, 8), p('M44 29c-8-10-4-20 6-22 10 2 14 12 6 22M57 32c10-8 20-4 22 6-2 10-12 12-22 4M54 43c8 10 4 20-6 20-9-3-11-12-3-20M42 40c-10 6-20 2-20-8 3-9 13-10 21-1'), p('M50 63v30M50 86c4-10 12-14 22-12-4 10-12 14-22 12z'),
  ],
  mushroom: [
    p('M10 50C10 24 30 10 50 10s40 14 40 40c0 6-80 6-80 0zM38 54c2 14-2 22-6 32 8 6 28 6 36 0-4-10-8-18-6-32'), c(34, 32, 6), c(58, 24, 5), c(70, 40, 5), c(48, 43, 3),
  ],
  sleepcat: [
    p('M10 74c-4-26 16-42 42-40 26 0 42 16 40 34-2 16-18 22-38 22H26c-8 0-15-6-16-16z'), p('M14 62L12 42l14 8M40 46l12-8 2 18'), p('M22 62c2 3 6 3 8 0M38 62c2 3 6 3 8 0M32 68l2 2 2-2M6 66l8 2M6 74l8 0M52 72l8-2M52 78l8 2'),
    p('M91 72c-6 16-30 18-44 12-6-4 0-10 6-7 10 4 20 2 26-4M66 40l-3 8M76 44l-4 8'),
  ],
  yarn: [
    c(46, 48, 34), p('M18 30c22 2 44 22 50 44M28 20c22 4 42 22 50 42M14 42c18 4 34 18 40 38M70 24C50 28 30 44 22 70M78 38C60 42 44 54 36 78M66 76c10 12 20 10 28 4'),
  ],
  owl: [
    p('M22 36C20 24 20 16 22 10c8 2 12 6 16 8 8-2 16-2 24 0 4-2 8-6 16-8 2 6 2 14 0 26 6 34-6 54-28 54S16 70 22 36z'), c(37, 36, 11), c(63, 36, 11), c(38, 37, 4), c(62, 37, 4), p('M46 46l4 8 4-8zM36 62c3 4 6 4 9 0M46 70c3 4 6 4 9 0M55 62c3 4 6 4 9 0M37 78c3 4 6 4 9 0M54 78c3 4 6 4 9 0M20 50c-6 12-2 24 8 30M80 50c6 12 2 24-8 30M40 90v5M46 90v5M54 90v5M60 90v5'),
  ],
  // ---------- space ----------
  planet: [
    c(50, 50, 25), p('M27 41C10 52 2 64 6 70c6 8 36-2 58-18C86 36 98 22 94 15c-4-6-20 2-35 12'), p('M36 34c6 3 12 3 18 0M44 66c8 2 15 0 21-5'), c(56, 42, 3), c(42, 46, 2),
  ],
  planet2: [c(50, 50, 34), p('M18 40c14 6 26-6 40 0s16 4 24-2M17 56c12 6 22-4 36 2s20 4 30-2M28 74c12 4 26-4 44 0'), c(38, 28, 5), c(60, 66, 4)],
  ufo: [
    p('M30 42c0-26 40-26 40 0'), e(50, 48, 42, 13), p('M28 46c8 6 36 6 44 0'), c(22, 50, 2.5), c(38, 55, 2.5), c(62, 55, 2.5), c(78, 50, 2.5), p('M34 62L22 92M66 62l12 30M44 64l-3 20M56 64l3 20M44 34c1-5 4-7 8-7'),
  ],
  astronaut: [
    p('M50 8c20 0 32 12 32 28S70 62 50 62 18 52 18 36 30 8 50 8z'), p('M50 20c13 0 21 6 21 16s-8 15-21 15-21-5-21-15 8-16 21-16zM36 34c1-5 4-7 8-8'), r(12, 28, 7, 16, 3), r(81, 28, 7, 16, 3), p('M30 58c-10 4-14 14-14 34h68c0-20-4-30-14-34'), r(38, 70, 24, 14, 3), c(45, 77, 2), c(54, 77, 2),
  ],
  spaceship: [
    p('M50 4c16 12 22 30 20 54H30C28 34 34 16 50 4zM37 22h26'), c(50, 36, 8), c(50, 36, 4), p('M30 44C18 50 14 60 16 76l15-10M70 44c12 6 16 16 14 32L69 66M34 58l-3 10h38l-3-10M42 68c-4 10 2 14 0 22 6-2 6-6 8-10 2 6 4 8 8 12 2-10 2-14 0-24'),
  ],
  comet: [c(28, 70, 16), p('M34 55L82 8M44 64L92 30M41 58L74 28'), c(24, 66, 3), c(33, 75, 2.5), c(24, 77, 1.5)],
  constellation: [p('M12 70L34 50 54 62 74 34 90 14M54 62l16 24M34 50L26 24'), c(12, 70, 4), c(34, 50, 5), c(54, 62, 4), c(74, 34, 5), c(90, 14, 3.5), c(70, 86, 4), c(26, 24, 3.5)],
  whale: [
    p('M8 54c0-22 20-32 38-30 22 2 28 24 42 22 0-8-6-12-6-20 6 0 10 4 12 8 2-6 4-8 4-14-2 24 2 58-38 60C30 82 8 76 8 54z'), p('M10 60c10 8 30 10 42 4M18 66l4 11M28 69l3 12M38 70l2 11'), c(26, 48, 3), p('M52 62c0 8 6 14 14 14M38 24c0-8-6-12-12-10M38 24c0-10 6-14 12-12'),
  ],
  octopus: [
    p('M24 56C16 20 34 8 50 8s34 12 26 48'), p('M24 56c-2 12-16 8-18 20 6 6 18 0 24-10-2 12-12 14-8 24 10 2 16-10 18-22 0 12-2 18 6 26 10-6 8-14 6-26 2 12 8 22 18 20 4-10-6-12-8-22 6 10 18 14 26 8-2-12-12-8-12-18'), c(40, 38, 5), c(60, 38, 5), p('M44 50c4 4 8 4 12 0M36 22l4 2M46 16l4 1M58 20l4-2'),
  ],
  jellyfish: [
    p('M16 46C16 22 32 10 50 10s34 12 34 36c-6 6-10 0-17 0s-10 6-17 6-10-6-17-6-11 6-17 0z'), p('M28 52c-6 12 6 18 0 32M42 54c-6 14 6 20 0 38M58 54c6 14-6 20 0 38M72 52c6 12-6 18 0 32M30 34c2-8 8-13 14-14'), c(60, 30, 3), c(50, 36, 2),
  ],
  fishy: [p('M8 50C20 28 48 22 70 44l22-16c-6 14-6 30 0 44L70 56C48 78 20 72 8 50z'), c(26, 46, 4), p('M38 34c6 10 6 22 0 32M48 42c4 2 4 6 0 8M58 42c4 2 4 6 0 8M48 54c4 2 4 6 0 8M76 46l8-4M76 54l8 4')],
  crab: [
    p('M24 62c0-14 12-22 26-22s26 8 26 22c0 12-12 18-26 18s-26-6-26-18zM42 42V30M58 42V30M44 66c4 4 8 4 12 0'), c(42, 26, 4), c(58, 26, 4),
    p('M26 54C14 52 10 42 12 32M74 54c12-2 16-12 14-22M12 32C2 28 2 14 12 10c-2 6 2 8 4 12 2-4 6-6 8-10 6 8 0 20-12 20zM88 32c10-4 10-18 0-22 2 6-2 8-4 12-2-4-6-6-8-10-6 8 0 20 12 20zM25 68L10 72 6 82M30 76L18 84v8M75 68l15 4 4 10M70 76l12 8v8'), c(40, 54, 2), c(60, 54, 2),
  ],
  mountains: [p('M4 84L36 26l20 34 12-18 28 42zM26 44l10 6 8-6 4 4M61 52l8 5 6-5'), c(76, 20, 9), p('M76 5v-3M76 38v3M61 20h-3M91 20h3M66 10l-2-2M86 10l2-2')],
  camp: [p('M50 14L8 82h84zM50 14l-5-8M50 14l5-8M50 36L32 82M50 36l18 46M50 36v46M4 82h92')],
  balloonair: [p('M50 6c22 0 34 15 34 32 0 14-14 24-22 34H38C30 62 16 52 16 38 16 21 28 6 50 6zM50 6c-12 10-14 46-4 66M50 6c12 10 14 46 4 66M18 32c18 8 46 8 64 0M20 48c18 6 42 6 60 0'), p('M40 72l3 10M60 72l-3 10M42 82h16v10a2 2 0 0 1-2 2H44a2 2 0 0 1-2-2z')],
  cube: [p('M50 8l38 20v44L50 92 12 72V28zM12 28l38 20 38-20M50 48v44M31 18l38 20M69 38v12')],
  torusknot: [c(38, 40, 26), c(62, 40, 26), c(50, 62, 26)],
  lion: [p('M50 8c8 0 10 6 17 6s13 4 14 11 7 9 7 16-5 10-5 17-5 12-12 14-12 8-21 8-14-6-21-8-12-7-12-14-5-10-5-17 6-9 7-16 7-11 14-11S42 8 50 8z'), p('M50 26c14 0 22 8 22 20S62 68 50 68 28 58 28 46s8-20 22-20zM30 30c-6-4-8 2-6 6M70 30c6-4 8 2 6 6'), c(41, 43, 2.5), c(59, 43, 2.5), p('M46 51h8l-4 5zM50 56v3M50 59c-2 4-7 4-9 1M50 59c2 4 7 4 9 1M32 52l6 1M68 52l-6 1')],
  elephant: [p('M34 30c10-8 34-8 46 2 10 8 10 22 10 34v22H76V70c-8 4-18 4-26 0v18H36V66c-6-2-8-6-8-10-2 8-2 16-10 18-8 0-10-8-8-12M34 30C22 22 10 32 12 48c0 8-2 12-6 12M34 30c14 0 20 10 16 22-4 8-16 8-22 4M90 48c5 4 5 10 4 16M36 82h14M76 82h14'), c(24, 42, 2.5)],
  giraffe: [p('M38 20l-8-2c-8 2-14 8-14 12 2 6 12 6 18 4l6 52h36V60c0-8-8-10-16-14L50 16zM38 20l-2-10M46 17l0-10M50 18l10-4-6 9M76 60l10 14M50 86V72h14v14'), c(36, 9, 2), c(46, 6, 2), c(33, 24, 2), p('M42 32l6-2 1 7-6 1zM45 46l6-1 3 8-8 1zM60 56l8 2 1 8-8-1zM48 62l7 0 0 6-6 0z')],
  // ---------- kanban ----------
  robot: [
    r(26, 18, 48, 34, 9), p('M50 18V8M20 30v12M80 30v12M42 44h16'), c(50, 6, 3), c(39, 32, 5), c(61, 32, 5), r(30, 56, 40, 28, 5), p('M44 52v4M56 52v4M30 62H18v14M70 62h12v14M38 84v10M62 84v10M32 94h12M56 94h12M38 66h10M38 74h6'), c(59, 70, 5),
  ],
  toolchest: [p('M8 40h84v44a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4zM32 40V26a6 6 0 0 1 6-6h24a6 6 0 0 1 6 6v14M8 58h32M60 58h32M40 28v12M60 28v12'), r(40, 50, 20, 16, 3), c(50, 58, 3)],
  parcels: [r(8, 50, 40, 40, 3), r(52, 50, 40, 40, 3), r(30, 12, 40, 38, 3), p('M22 50v14l6-4 6 4V50M66 50v14l6-4 6 4V50M44 12v14l6-4 6 4V12M14 82h10M58 82h10M36 43h10')],
  gears: [p('M36 16h12l2 9 7 4 9-4 7 10-6 7v7l6 7-7 10-9-4-7 4-2 9H36l-2-9-7-4-9 4-7-10 6-7v-7l-6-7 7-10 9 4 7-4z'), c(42, 46, 11), c(80, 78, 6), p('M80 62v5M80 89v5M64 78h5M91 78h5M69 67l4 4M87 85l4 4M91 67l-4 4M73 85l-4 4')],
  gamepadbig: [p('M30 32h40c16 0 24 14 26 34 1 12-10 16-18 8L68 64H32L22 74c-8 8-19 4-18-8 2-20 10-34 26-34zM28 40v14M21 47h14'), c(68, 42, 3), c(76, 48, 3), c(62, 49, 3), c(70, 55, 3), p('M44 32v-8h12v8')],
  arcade: [p('M26 10h44l6 12v16l-6 10 8 14v30H22V62l8-14V22zM26 10v12h50M34 28h32v18H34zM22 62h56M40 54v-6'), c(40, 46, 0.1), c(54, 55, 2), c(62, 55, 2), r(40, 72, 20, 12, 2)],
  crane: [p('M30 92V14M42 92V14M30 14h12M36 4L30 14M36 4l6 10M30 26l12 12M42 26L30 38M30 38l12 12M42 38L30 50M30 50l12 12M42 50L30 62M30 62l12 12M42 62L30 74M30 74l12 12M22 92h28M42 14h50v8H42M30 14H10v8h20M36 4l42 10M54 14l6 8M66 14l6 8M80 22v24M74 46h12M72 54l8-8 8 8v14H72z'), r(8, 22, 14, 12, 2)],
  burger: [p('M12 42C12 22 30 12 50 12s38 10 38 30zM10 50c8-4 12 6 20 2s12-4 20 0 12 4 20 0 12-4 20-2M12 60h76v6H12zM12 74h76c0 10-6 14-14 14H26c-8 0-14-4-14-14z'), p('M34 26l3 3M50 22l3 3M64 28l3 3M44 33l3 3')],
  ramen: [p('M8 46h84c0 20-12 34-26 38v6H34v-6C20 80 8 66 8 46zM60 46L86 8M68 46L94 14'), p('M20 46c0-8 8-12 14-8 4-8 16-8 20 0 4-4 12-2 12 8M30 46c0-4 6-4 6 0M44 46c0-6 8-6 8 0M20 60c10 4 14-4 22 0s14 4 22 0 10-2 16 0')],
  // ---------- calendar ----------
  wallcal: [r(12, 16, 76, 74, 7), p('M12 36h76M30 8v14M50 8v14M70 8v14'), r(22, 44, 10, 9, 2), r(39, 44, 10, 9, 2), r(56, 44, 10, 9, 2), r(73, 44, 8, 9, 2), r(22, 59, 10, 9, 2), r(56, 59, 10, 9, 2), r(73, 59, 8, 9, 2), r(22, 74, 10, 9, 2), r(39, 74, 10, 9, 2), p('M39 64l4 4 8-9')],
  bdaycake: [p('M14 88h72M20 88V62a5 5 0 0 1 5-5h50a5 5 0 0 1 5 5v26M30 57V42a5 5 0 0 1 5-5h30a5 5 0 0 1 5 5v15M20 68c5 7 10 7 15 0 5 7 10 7 15 0 5 7 10 7 15 0 5 7 10 7 15 0M30 45c4 5 7 5 10 0 3 5 7 5 10 0 3 5 7 5 10 0 3 5 7 5 10 0'), p('M40 37V22M50 37V20M60 37V22M40 17c-3-3 0-6 0-8 0 2 3 5 0 8zM50 15c-3-3 0-6 0-8 0 2 3 5 0 8zM60 17c-3-3 0-6 0-8 0 2 3 5 0 8z')],
  balloons: [p('M30 12c12 0 18 9 18 19S40 52 30 52 12 41 12 31s6-19 18-19zM27 52l3 4 3-4M68 6c12 0 18 9 18 19S78 46 68 46 50 35 50 25 56 6 68 6zM65 46l3 4 3-4M30 56c4 14 14 22 20 38M68 50c-6 16-14 26-18 44M20 28c0-5 3-8 7-9M58 22c0-5 3-8 7-9')],
  present: [r(16, 44, 68, 46, 4), r(10, 30, 80, 14, 3), p('M44 30v60M56 30v60M50 30C40 30 24 26 26 16c4-10 20 0 24 14zM50 30c10 0 26-4 24-14-4-10-20 0-24 14zM24 60h10M66 60h10M24 74h10M66 74h10')],
  bell2: [c(50, 54, 32), c(50, 54, 25), p('M50 38v16l11 8M22 24C14 14 26 4 36 12zM78 24c8-10-4-20-14-12zM28 78l-8 12M72 78l8 12M50 22v-8M44 14h12M50 33v2M50 73v2M71 54h-2M31 54h-2')],
  snowman: [c(50, 66, 25), c(50, 28, 15), p('M34 16h32M40 16V4h20v12M26 56L8 44M14 48l-6 6M74 56l18-12M86 48l6 6M37 40c8 5 18 5 26 0M58 42l6 14'), c(45, 26, 1.6), c(55, 26, 1.6), p('M50 30l8 2-8 2M50 56v.1M50 66v.1M50 76v.1')],
  suitcase: [r(16, 30, 68, 54, 7), p('M36 30V16a5 5 0 0 1 5-5h18a5 5 0 0 1 5 5v14M30 30v54M70 30v54M28 84v7M72 84v7'), c(50, 50, 9), p('M41 50h18M50 41c-4 5-4 13 0 18M50 41c4 5 4 13 0 18M42 70h16')],
  passport: [r(20, 8, 60, 84, 6), c(50, 42, 17), p('M33 42h34M50 25c-8 9-8 25 0 34M50 25c8 9 8 25 0 34M36 72h28M42 80h16')],
  sunface: [c(50, 50, 22), p('M50 20V6M50 80v14M20 50H6M80 50h14M29 29L19 19M71 71l10 10M71 29l10-10M29 71L19 81M38 23l-3-9M62 23l3-9M38 77l-3 9M62 77l3 9M23 38l-9-3M77 38l9-3M23 62l-9 3M77 62l9 3M40 46c2-3 5-3 7 0M53 46c2-3 5-3 7 0M41 55c4 6 14 6 18 0')],
  moonface: [p('M62 8C36 8 16 26 16 50s20 42 46 42c8 0 14-2 20-6C62 82 50 68 50 50s12-32 32-36c-6-4-12-6-20-6zM36 44c2 3 6 3 8 0M34 60c4 5 9 6 14 4'), p('M76 38l3 7 7 3-7 3-3 7-3-7-7-3 7-3z')],
  raincloud: [p('M26 60a17 17 0 0 1 0-34 24 24 0 0 1 46-4 19 19 0 0 1 2 38zM30 70l-5 12M46 70l-5 12M62 70l-5 12M76 70l-5 12M38 84l-3 8M54 84l-3 8M32 38c3-5 7-6 12-5')],
  brolly: [p('M50 14C26 14 10 30 8 52c8-8 16-8 21 0 6-8 15-8 21 0 6-8 15-8 21 0 5-8 13-8 21 0C90 30 74 14 50 14zM50 14V6M50 14c-12 8-20 22-21 38M50 14c12 8 20 22 21 38M50 52v32c0 10-14 10-14 0')],
  gramophone: [r(20, 66, 56, 22, 4), e(48, 62, 24, 5), p('M56 62c6-6 6-16 2-22M58 40C44 40 30 30 28 10c18-6 44-2 60 14-6 12-16 18-30 16zM28 10c12 4 40 6 60 14M58 40c-6-10-10-20-12-28M58 40c4-6 8-14 12-24M76 76h8v-8M30 77h12')],
  guitarbig: [p('M56 44L82 12l8 8-32 28c8 8 4 16-4 18-2 10-8 14-14 20-10 8-24 4-30-4s-4-20 6-26c8-4 10-8 14-14 4-8 12-10 18-2zM82 12l4-6M90 20l5-4M78 16l6 7'), c(42, 58, 8), p('M22 68l8 8M36 64l36-40')],
};

/** Each pattern: the view it's drawn for, large, medium and small drawings, and the filler marks. */
export const PATTERNS = [
  // Tidy: a page, a desk, a quiet corner
  { id: 'stationery', label: 'Stationery', view: 'tidy', seed: 11, big: ['typewriter', 'notebook', 'inkwell'], mid: ['pencil', 'paperclip', 'scissors', 'ruler', 'highlighter', 'sticky-note', 'feather', 'stamp', 'pencil-ruler', 'mail', 'pen-tool', 'glasses', 'calculator', 'paintbrush'], small: ['pin', 'bookmark', 'eraser', 'tag', 'asterisk', 'send'], fill: ['dot', 'ring', 'plus', 'dash'] },
  { id: 'library', label: 'Library', view: 'tidy', seed: 22, big: ['openbook', 'books', 'owl'], mid: ['library', 'glasses', 'lamp-desk', 'book', 'scroll-text', 'bookmark', 'graduation-cap', 'globe', 'newspaper', 'armchair', 'hourglass', 'key'], small: ['quote', 'feather', 'letter-a', 'ampersand', 'sparkle', 'leaf'], fill: ['dot', 'ring', 'star', 'dash'] },
  { id: 'cafe', label: 'Café', view: 'tidy', seed: 33, big: ['teapot', 'pancakes', 'plant'], mid: ['coffee', 'cookie', 'donut', 'cup-soda', 'cake-slice', 'croissant', 'cupcake', 'milk', 'sandwich', 'ice-cream-cone', 'cherry', 'candy'], small: ['bean', 'heart', 'cherry', 'cookie', 'bean'], fill: ['dot', 'ring', 'heart', 'dash'] },
  { id: 'garden', label: 'Garden', view: 'tidy', seed: 44, big: ['monstera', 'tulip', 'daisy', 'mushroom'], mid: ['leaf', 'flower-2', 'flower', 'sprout', 'bug', 'snail', 'rose', 'shrub', 'bird', 'clover', 'wheat', 'squirrel', 'plant-pot', 'shovel'], small: ['leaf', 'clover', 'droplet', 'sprout', 'worm'], fill: ['dot', 'ring', 'petal', 'dash'] },
  { id: 'cats', label: 'Lazy cats', view: 'tidy', seed: 55, big: ['sleepcat', 'yarn', 'sleepcat'], mid: ['cat', 'fish', 'paw-print', 'cat', 'milk', 'sofa', 'rat', 'bird', 'lamp', 'cat', 'plant-pot', 'mouse', 'box'], small: ['paw-print', 'fish', 'heart', 'moon', 'paw-print'], fill: ['dot', 'ring', 'heart', 'dash'] },
  // Space: anywhere you can roam
  { id: 'cosmos', label: 'Cosmos', view: 'space', seed: 66, big: ['planet', 'astronaut', 'ufo', 'spaceship', 'planet2'], mid: ['comet', 'satellite', 'telescope', 'moon-star', 'orbit', 'constellation', 'galaxy', 'satellite-dish', 'earth', 'atom'], small: ['star', 'sparkle', 'moon', 'sparkles', 'star'], fill: ['dot', 'star', 'plus', 'ring'] },
  { id: 'zoo', label: 'Zoo', view: 'space', seed: 77, big: ['lion', 'elephant', 'giraffe', 'owl', 'monstera'], mid: ['panda', 'rabbit', 'turtle', 'banana', 'bird', 'squirrel', 'snail', 'tree-palm', 'duck', 'dog', 'carrot', 'citrus', 'cherry', 'bug'], small: ['paw-print', 'leaf', 'flower', 'bone', 'clover', 'footprints'], fill: ['dot', 'petal', 'ring', 'dash'] },
  { id: 'ocean', label: 'Deep sea', view: 'space', seed: 88, big: ['whale', 'octopus', 'jellyfish', 'fishy', 'crab'], mid: ['anchor', 'shell', 'ship-wheel', 'sailboat', 'fish', 'turtle', 'life-buoy', 'lighthouse', 'shrimp', 'big-wave', 'fish-symbol', 'compass'], small: ['shell', 'droplets', 'fish', 'bubbles', 'waves-horizontal'], fill: ['ring', 'dot', 'ring', 'wave'] },
  { id: 'explorer', label: 'Explorer', view: 'space', seed: 99, big: ['mountains', 'camp', 'balloonair'], mid: ['compass', 'map', 'binoculars', 'tree-pine', 'backpack', 'flame-kindling', 'kayak', 'trees', 'signpost', 'flashlight', 'tent-tree', 'axe', 'footprints', 'mountain-snow', 'caravan'], small: ['flag', 'leaf', 'map-pin', 'sun', 'navigation'], fill: ['dot', 'plus', 'tri', 'dash'] },
  { id: 'ideas', label: 'Big ideas', view: 'space', seed: 111, big: ['cube', 'torusknot', 'constellation', 'planet2'], mid: ['lightbulb', 'brain', 'shapes', 'waypoints', 'puzzle', 'pyramid', 'infinity', 'atom', 'spline', 'cylinder', 'origami', 'magnet', 'dna', 'network', 'cone', 'torus'], small: ['zap', 'sparkles', 'triangle', 'hexagon', 'diamond', 'pi'], fill: ['dot', 'plus', 'tri', 'square', 'ring'] },
  // Kanban: getting things moving
  { id: 'workshop', label: 'Workshop', view: 'kanban', seed: 122, big: ['toolchest', 'gears', 'crane'], mid: ['hammer', 'wrench', 'drill', 'ruler', 'hard-hat', 'paint-roller', 'screwdriver', 'anvil', 'traffic-cone', 'axe', 'pickaxe', 'paint-bucket', 'trowel', 'brick-wall', 'magnet'], small: ['bolt', 'nut', 'screw', 'cog', 'nut'], fill: ['dot', 'plus', 'ring', 'dash'] },
  { id: 'robots', label: 'Robots', view: 'kanban', seed: 133, big: ['robot', 'gears', 'robot'], mid: ['bot', 'cpu', 'robot-arm', 'plug', 'circuit-board', 'joystick', 'radar', 'drone', 'cable', 'robot-vacuum', 'gauge', 'microchip', 'antenna', 'keyboard'], small: ['zap', 'cog', 'bolt', 'toggle-right', 'nut'], fill: ['dot', 'plus', 'square', 'ring'] },
  { id: 'arcade', label: 'Arcade', view: 'kanban', seed: 144, big: ['gamepadbig', 'arcade', 'robot'], mid: ['ghost', 'joystick', 'dices', 'trophy', 'gamepad-2', 'puzzle', 'chess-knight', 'sword', 'toy-brick', 'rocket', 'castle', 'crown', 'tic-tac-toe', 'medal', 'gem', 'playing-cards'], small: ['heart', 'star', 'zap', 'dice-5', 'coins', 'gem'], fill: ['plus', 'square', 'tri', 'dot', 'ring'] },
  { id: 'delivery', label: 'On the go', view: 'kanban', seed: 155, big: ['parcels', 'balloonair', 'spaceship'], mid: ['truck', 'package', 'forklift', 'plane', 'ship-cargo', 'warehouse', 'moped', 'container', 'store', 'van', 'box', 'train-front', 'helicopter', 'traffic-cone', 'shopping-cart'], small: ['tag', 'map-pin', 'send', 'package', 'milestone'], fill: ['dot', 'dash', 'square', 'ring'] },
  { id: 'kitchen', label: 'Street food', view: 'kanban', seed: 166, big: ['burger', 'ramen', 'pancakes'], mid: ['pizza', 'chef-hat', 'cooking-pot', 'carrot', 'avocado', 'egg-fried', 'popcorn', 'broccoli', 'ice-cream-bowl', 'shrimp', 'cheese', 'salad', 'banana', 'cup-soda', 'drumstick'], small: ['cherry', 'apple', 'grape', 'candy', 'citrus', 'bean'], fill: ['dot', 'ring', 'petal', 'dash'] },
  // Calendar: days worth marking
  { id: 'celebrate', label: 'Celebrations', view: 'calendar', seed: 177, big: ['bdaycake', 'balloons', 'present'], mid: ['party-popper', 'gift', 'ice-cream-cone', 'cupcake', 'candy', 'crown', 'lollipop', 'balloon', 'cake-slice', 'ribbon', 'eighth-notes', 'ticket', 'martini', 'camera', 'drama'], small: ['heart', 'star', 'sparkle', 'candy', 'sparkles'], fill: ['dot', 'star', 'heart', 'dash', 'ring'] },
  { id: 'seasons', label: 'Four seasons', view: 'calendar', seed: 188, big: ['snowman', 'brolly', 'sunface', 'tulip'], mid: ['snowflake', 'leaf', 'umbrella', 'flower-2', 'tree-pine', 'parasol', 'cloud-snow', 'ice-skate', 'squirrel', 'tree-deciduous', 'cloud-sun', 'thermometer-sun', 'beach-ball', 'popsicle', 'wind'], small: ['snowflake', 'leaf', 'droplet', 'sun', 'flower'], fill: ['dot', 'ring', 'petal', 'plus'] },
  { id: 'daynight', label: 'Day and night', view: 'calendar', seed: 199, big: ['sunface', 'moonface', 'raincloud', 'bell2'], mid: ['cloud-moon', 'sunrise', 'alarm-clock', 'hourglass', 'cloud-sun', 'moon-star', 'coffee', 'bed', 'rainbow', 'cloud-lightning', 'watch', 'sunset', 'eclipse', 'lamp'], small: ['star', 'moon', 'cloud', 'sparkle', 'sun'], fill: ['dot', 'star', 'ring', 'plus'] },
  { id: 'travel', label: 'Holidays', view: 'calendar', seed: 211, big: ['suitcase', 'passport', 'balloonair', 'wallcal'], mid: ['plane', 'tree-palm', 'camera', 'ticket', 'sailboat', 'parasol', 'globe', 'cable-car', 'ferris-wheel', 'hotel', 'map', 'bus', 'landmark', 'tickets-plane', 'beach-ball'], small: ['map-pin', 'sun', 'heart', 'star', 'plane'], fill: ['dot', 'dash', 'ring', 'plus'] },
  { id: 'music', label: 'Weekend', view: 'calendar', seed: 222, big: ['gramophone', 'guitarbig', 'gamepadbig'], mid: ['headphones', 'mic-vocal', 'disc-3', 'piano', 'drum', 'clapperboard', 'popcorn', 'cassette-tape', 'boom-box', 'pizza', 'gamepad-2', 'camera', 'ticket', 'radio', 'palette', 'bowling'], small: ['eighth-note', 'eighth-notes', 'star', 'heart', 'clef-treble'], fill: ['dot', 'note', 'ring', 'plus'] },
];
