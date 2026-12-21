/**
 * N3 — Organização adaptável: pilha vertical de blocos abstratos.
 *
 * Zonas em pilha (cabeçalho: tipo → marca → divisória → descrição; preço;
 * faixa; identificação inferior), ancorada pela BASE: a pilha fecha na
 * base da área, sobrando o vazio no topo.
 *
 * Cascata mensurável, nesta ordem:
 *  (1) reduzir respiros até o mínimo (gap → minGap)
 *  (2) condensar (distorção horizontal até o piso do bloco)
 *  (3) degraus de escala dos blocos do cabeçalho, respeitando os pisos
 *  (4) quebra em 2 linhas balanceadas
 *  (5) realocação/ausência de bloco opcional (sem dado = não entra)
 *  (6) redução do inteiro até o piso
 *  (7) sinalizar violações — nunca cortar/sobrepor/esconder em silêncio
 */

export type OrganizerBlock = {
  id: string;
  role: string;
  width: number;
  height: number;
  floorHeight?: number;
  condensable?: { minDistortion: number };
  breakable?: boolean;
  optional?: boolean;
};

export type OrganizerArea = { width: number; height: number; minGap: number; gap: number };

export type OrganizerProfile = {
  floors?: Readonly<Record<string, number>>;
};

export type Placement = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scaleX?: number;
  scaleY?: number;
  lines?: number;
};

export type OrganizerViolation = { blockId: string; kind: string; detail: string };

export type OrganizeResult = {
  placements: Placement[];
  stepsApplied: string[];
  violations: OrganizerViolation[];
};

const HEADER_ROLES = new Set(['type', 'brand', 'divider', 'description', 'header']);
const WHOLE_ROLES = new Set(['whole', 'price-whole', 'price']);

type Work = {
  block: OrganizerBlock;
  w: number;
  h: number;
  /** Escala uniforme (degraus 3/6). */
  uniform: number;
  /** Distorção horizontal adicional (degrau 2). */
  condense: number;
  lines: number;
  removed: boolean;
};

export function organizeBlocks(
  blocks: OrganizerBlock[],
  area: OrganizerArea,
  profile?: OrganizerProfile
): OrganizeResult {
  const steps: string[] = [];
  const work: Work[] = blocks.map(block => ({
    block, w: block.width, h: block.height, uniform: 1, condense: 1, lines: 1, removed: false,
  }));
  let gap = area.gap;

  const floorOf = (b: Work) => b.block.floorHeight ?? profile?.floors?.[b.block.role] ?? 0;
  const active = () => work.filter(b => !b.removed);
  const totalHeight = () => {
    const a = active();
    return a.reduce((s, b) => s + b.h, 0) + (a.length > 1 ? gap * (a.length - 1) : 0);
  };
  const overY = () => totalHeight() > area.height;
  const overX = (b: Work) => b.w > area.width;
  const anyOverX = () => active().some(overX);
  // Largura efetiva: base, dividida pela quebra de linhas, × escala uniforme × condensação.
  const effWidth = (b: Work) => (b.block.width / b.lines) * b.uniform * b.condense;

  // (1) reduzir respiros até o mínimo
  if (overY() && gap > area.minGap) {
    gap = Math.max(area.minGap, gap - (totalHeight() - area.height));
    if (overY()) gap = area.minGap;
    steps.push('reduce-gaps');
  }

  // (2) condensar blocos largos demais (distorção horizontal até o piso)
  for (const b of active()) {
    if (overX(b) && b.block.condensable) {
      const needed = area.width / b.w;
      const sx = Math.max(b.block.condensable.minDistortion, needed);
      if (sx < 1) {
        b.condense = sx;
        b.w = effWidth(b);
        steps.push(`condense:${b.block.id}`);
      }
    }
  }

  // (3) degraus de escala dos blocos do cabeçalho, respeitando os pisos
  if (overY()) {
    const headers = active().filter(b => HEADER_ROLES.has(b.block.role));
    const excess = totalHeight() - area.height;
    const reducible = headers.reduce((s, b) => s + Math.max(0, b.h - floorOf(b)), 0);
    if (excess > 0 && reducible > 0) {
      const cut = Math.min(excess, reducible);
      for (const b of headers) {
        const room = Math.max(0, b.h - floorOf(b));
        if (room <= 0) continue;
        b.h = b.h - cut * (room / reducible);
        b.uniform = b.h / b.block.height;
        b.w = effWidth(b);
      }
      steps.push('scale-header');
    }
  }

  // (4) quebra em 2 linhas balanceadas (resolve largura; consome altura livre)
  for (const b of active()) {
    if (overX(b) && b.block.breakable && b.lines === 1) {
      const heightIfBroken = totalHeight() - b.h + b.h * 2;
      if (heightIfBroken <= area.height) {
        b.lines = 2;
        b.h = b.h * 2;
        b.w = effWidth(b);
        steps.push(`break-lines:${b.block.id}`);
      }
    }
  }

  // (5) ausência de bloco opcional
  if (overY() || anyOverX()) {
    for (const b of active()) {
      if (!(overY() || anyOverX())) break;
      if (b.block.optional) {
        b.removed = true;
        steps.push(`omit-optional:${b.block.id}`);
      }
    }
  }

  // (6) redução do inteiro até o piso
  if (overY()) {
    for (const b of active().filter(x => WHOLE_ROLES.has(x.block.role))) {
      if (!overY()) break;
      const floor = floorOf(b);
      if (floor > 0 && b.h > floor) {
        b.h = Math.max(floor, b.h - (totalHeight() - area.height));
        b.uniform = b.h / b.block.height;
        b.w = effWidth(b);
        steps.push(`reduce-whole:${b.block.id}`);
      }
    }
  }

  // Montagem da pilha de baixo para cima (âncora pela base: fecha na base,
  // margem inferior 0 e o vazio sobra no topo).
  const placed: Placement[] = [];
  let cursorBottom = area.height;
  const ordered = active();
  for (let i = ordered.length - 1; i >= 0; i--) {
    const b = ordered[i];
    const y = cursorBottom - b.h;
    const x = Math.max(0, (area.width - b.w) / 2);
    const scaleX = b.uniform * b.condense;
    placed.unshift({
      id: b.block.id, x, y, width: b.w, height: b.h,
      ...(scaleX !== 1 ? { scaleX } : {}),
      ...(b.uniform !== 1 ? { scaleY: b.uniform } : {}),
      ...(b.lines !== 1 ? { lines: b.lines } : {}),
    });
    cursorBottom = y - gap;
  }
  // (7) sinalizar o que nem o último degrau resolveu — sem sobrepor:
  // a pilha sequencial com respiro nunca sobrepõe, mesmo fora da área.
  const violations: OrganizerViolation[] = [];
  for (const p of placed) {
    const b = work.find(w => w.block.id === p.id)!;
    if (p.y < 0 || p.x + p.width > area.width || p.y + p.height > area.height) {
      violations.push({ blockId: p.id, kind: 'outside-area', detail: `bloco ${p.id} fora da área útil` });
    }
    const floor = floorOf(b);
    if (floor > 0 && p.height < floor) {
      violations.push({ blockId: p.id, kind: 'below-floor', detail: `bloco ${p.id} abaixo do piso ${floor}` });
    }
    if (p.width > area.width) {
      violations.push({ blockId: p.id, kind: 'does-not-fit', detail: `bloco ${p.id} não cabe na largura mesmo após a cascata` });
    }
  }
  if (overY() && ordered.length > 0 && !violations.some(v => v.kind === 'does-not-fit')) {
    violations.push({ blockId: ordered[0].block.id, kind: 'does-not-fit', detail: 'pilha excede a altura útil mesmo após a cascata' });
  }

  return { placements: placed, stepsApplied: steps, violations };
}
