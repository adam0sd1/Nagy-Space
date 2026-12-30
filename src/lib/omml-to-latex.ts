const UNICODE_TO_LATEX: Record<string, string> = {
  'α': '\\alpha ',
  'β': '\\beta ',
  'γ': '\\gamma ',
  'δ': '\\delta ',
  'ε': '\\varepsilon ',
  'ζ': '\\zeta ',
  'η': '\\eta ',
  'θ': '\\theta ',
  'ι': '\\iota ',
  'κ': '\\kappa ',
  'λ': '\\lambda ',
  'μ': '\\mu ',
  'ν': '\\nu ',
  'ξ': '\\xi ',
  'π': '\\pi ',
  'ρ': '\\rho ',
  'σ': '\\sigma ',
  'τ': '\\tau ',
  'υ': '\\upsilon ',
  'φ': '\\varphi ',
  'χ': '\\chi ',
  'ψ': '\\psi ',
  'ω': '\\omega ',
  'Γ': '\\Gamma ',
  'Δ': '\\Delta ',
  'Θ': '\\Theta ',
  'Λ': '\\Lambda ',
  'Ξ': '\\Xi ',
  'Π': '\\Pi ',
  'Σ': '\\Sigma ',
  'Φ': '\\Phi ',
  'Ψ': '\\Psi ',
  'Ω': '\\Omega ',
  '∞': '\\infty ',
  '±': '\\pm ',
  '∓': '\\mp ',
  '×': '\\times ',
  '÷': '\\div ',
  '·': '\\cdot ',
  '•': '\\cdot ',
  '≤': '\\leq ',
  '≥': '\\geq ',
  '≠': '\\neq ',
  '≈': '\\approx ',
  '≡': '\\equiv ',
  '∝': '\\propto ',
  '→': '\\rightarrow ',
  '←': '\\leftarrow ',
  '↔': '\\leftrightarrow ',
  '⇒': '\\Rightarrow ',
  '⇔': '\\Leftrightarrow ',
  '↑': '\\uparrow ',
  '↓': '\\downarrow ',
  '∂': '\\partial ',
  '∇': '\\nabla ',
  '∑': '\\sum ',
  '∏': '\\prod ',
  '∫': '\\int ',
  '∮': '\\oint ',
  '√': '\\sqrt',
  '°': '^{\\circ}',
  '′': "'",
  '″': "''",
  '∈': '\\in ',
  '∉': '\\notin ',
  '⊂': '\\subset ',
  '⊆': '\\subseteq ',
  '∪': '\\cup ',
  '∩': '\\cap ',
  '∅': '\\emptyset ',
  '∀': '\\forall ',
  '∃': '\\exists ',
  '∴': '\\therefore ',
  '∵': '\\because ',
  '∥': '\\parallel ',
  '⊥': '\\perp ',
  '∠': '\\angle ',
  '∆': '\\Delta '
};

function mapUnicodeSymbols(text: string): string {
  let out = '';
  for (const ch of text) {
    out += UNICODE_TO_LATEX[ch] ?? ch;
  }
  return out;
}

function localName(node: Element | null | undefined): string {
  if (!node) return '';
  return (node.localName || node.nodeName.split(':').pop() || '').toLowerCase();
}

function childElements(node: Element): Element[] {
  const list: Element[] = [];
  for (let i = 0; i < node.childNodes.length; i++) {
    const c = node.childNodes[i];
    if (c.nodeType === 1) list.push(c as Element);
  }
  return list;
}

function findChild(node: Element, name: string): Element | undefined {
  const target = name.toLowerCase();
  return childElements(node).find((c) => localName(c) === target);
}

function getAttrVal(prNode: Element | undefined, propName: string): string {
  if (!prNode) return '';
  const prop = findChild(prNode, propName);
  if (!prop) return '';
  return (
    prop.getAttribute('m:val') ||
    prop.getAttribute('val') ||
    prop.getAttribute('w:val') ||
    ''
  ).trim();
}

function convertChildren(node: Element | undefined): string {
  if (!node) return '';
  return childElements(node).map((c) => convertOmmlNode(c)).join('');
}

function convertOmmlNode(node: Element): string {
  const name = localName(node);

  if (name === 'omathpara') {
    const parts = childElements(node)
      .filter((c) => localName(c) === 'omath')
      .map((c) => convertOmmlNode(c).trim())
      .filter(Boolean);
    return parts.join(' \\\\ ');
  }

  if (name === 'omath') {
    return convertChildren(node).trim();
  }

  if (name === 'r') {
    const tNodes = childElements(node).filter((c) => localName(c) === 't');
    if (tNodes.length > 0) {
      return mapUnicodeSymbols(tNodes.map((t) => t.textContent || '').join(''));
    }
    return mapUnicodeSymbols(node.textContent || '');
  }

  if (name === 't') {
    return mapUnicodeSymbols(node.textContent || '');
  }

  if (name === 'f') {
    const fPr = findChild(node, 'fPr');
    const fType = getAttrVal(fPr, 'type').toLowerCase();
    const num = convertChildren(findChild(node, 'num')).trim() || ' ';
    const den = convertChildren(findChild(node, 'den')).trim() || ' ';
    if (fType === 'lin' || fType === 'skw') {
      return `{${num}}/{${den}}`;
    }
    return `\\frac{${num}}{${den}}`;
  }

  if (name === 'ssup') {
    const base = convertChildren(findChild(node, 'e')).trim();
    const sup = convertChildren(findChild(node, 'sup')).trim();
    return `{${base}}^{${sup}}`;
  }

  if (name === 'ssub') {
    const base = convertChildren(findChild(node, 'e')).trim();
    const sub = convertChildren(findChild(node, 'sub')).trim();
    return `{${base}}_{${sub}}`;
  }

  if (name === 'ssubsup') {
    const base = convertChildren(findChild(node, 'e')).trim();
    const sub = convertChildren(findChild(node, 'sub')).trim();
    const sup = convertChildren(findChild(node, 'sup')).trim();
    return `{${base}}_{${sub}}^{${sup}}`;
  }

  if (name === 'spre') {
    const base = convertChildren(findChild(node, 'e')).trim();
    const sub = convertChildren(findChild(node, 'sub')).trim();
    const sup = convertChildren(findChild(node, 'sup')).trim();
    return `{}_{${sub}}^{${sup}}{${base}}`;
  }

  if (name === 'rad') {
    const deg = convertChildren(findChild(node, 'deg')).trim();
    const body = convertChildren(findChild(node, 'e')).trim();
    return deg ? `\\sqrt[${deg}]{${body}}` : `\\sqrt{${body}}`;
  }

  if (name === 'nary') {
    const pr = findChild(node, 'naryPr');
    const chr = getAttrVal(pr, 'chr') || '∫';
    let op = '\\int';
    if (chr === '∑') op = '\\sum';
    else if (chr === '∏') op = '\\prod';
    else if (chr === '∮') op = '\\oint';
    else if (chr === '⋃') op = '\\bigcup';
    else if (chr === '⋂') op = '\\bigcap';
    const sub = convertChildren(findChild(node, 'sub')).trim();
    const sup = convertChildren(findChild(node, 'sup')).trim();
    const e = convertChildren(findChild(node, 'e')).trim();
    return `${op}${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''} ${e}`;
  }

  if (name === 'd') {
    const pr = findChild(node, 'dPr');
    const beg = getAttrVal(pr, 'begChr') || '(';
    const end = getAttrVal(pr, 'endChr') || ')';
    const sep = getAttrVal(pr, 'sepChr') || ', ';
    const mapDelim = (d: string) => {
      if (!d) return '.';
      if (d === '{' || d === '}') return `\\${d}`;
      if (d === '|') return '|';
      if (d === '‖') return '\\|';
      if (d === '⟨') return '\\langle ';
      if (d === '⟩') return '\\rangle ';
      return d;
    };
    const items = childElements(node)
      .filter((c) => localName(c) === 'e')
      .map((e) => convertChildren(e).trim());
    return `\\left${mapDelim(beg)} ${items.join(sep)} \\right${mapDelim(end)}`;
  }

  if (name === 'm') {
    const rows = childElements(node)
      .filter((c) => localName(c) === 'mr')
      .map((mr) =>
        childElements(mr)
          .filter((c) => localName(c) === 'e')
          .map((e) => convertChildren(e).trim())
          .join(' & ')
      );
    return `\\begin{pmatrix} ${rows.join(' \\\\ ')} \\end{pmatrix}`;
  }

  if (name === 'eqarr') {
    const rows = childElements(node)
      .filter((c) => localName(c) === 'e')
      .map((e) => convertChildren(e).trim())
      .filter(Boolean);
    return `\\begin{aligned} ${rows.join(' \\\\ ')} \\end{aligned}`;
  }

  if (name === 'func') {
    const fName = convertChildren(findChild(node, 'fName')).trim();
    const e = convertChildren(findChild(node, 'e')).trim();
    const knownFuncs = new Set(['sin', 'cos', 'tan', 'csc', 'sec', 'cot', 'ln', 'log', 'lim', 'exp', 'max', 'min']);
    const cleaned = fName.replace(/\\+/g, '').trim().toLowerCase();
    const texFn = knownFuncs.has(cleaned) ? `\\${cleaned}` : `\\operatorname{${fName}}`;
    return `${texFn}\\left(${e}\\right)`;
  }

  if (name === 'bar') {
    const pr = findChild(node, 'barPr');
    const pos = getAttrVal(pr, 'pos').toLowerCase();
    const e = convertChildren(findChild(node, 'e')).trim();
    return pos === 'bot' ? `\\underline{${e}}` : `\\overline{${e}}`;
  }

  if (name === 'acc') {
    const pr = findChild(node, 'accPr');
    const chr = getAttrVal(pr, 'chr');
    const e = convertChildren(findChild(node, 'e')).trim();
    if (chr === '\u20D7' || chr === '→' || chr === '⃗') return `\\vec{${e}}`;
    if (chr === '\u0302' || chr === '^') return `\\hat{${e}}`;
    if (chr === '\u0307' || chr === '˙') return `\\dot{${e}}`;
    if (chr === '\u0308' || chr === '¨') return `\\ddot{${e}}`;
    if (chr === '\u0303' || chr === '~') return `\\tilde{${e}}`;
    if (chr === '\u0304' || chr === '¯') return `\\bar{${e}}`;
    return `\\vec{${e}}`;
  }

  if (name === 'groupchr') {
    const pr = findChild(node, 'groupChrPr');
    const pos = getAttrVal(pr, 'pos').toLowerCase();
    const e = convertChildren(findChild(node, 'e')).trim();
    return pos === 'top' ? `\\overbrace{${e}}` : `\\underbrace{${e}}`;
  }

  if (name === 'limlow') {
    const e = convertChildren(findChild(node, 'e')).trim();
    const lim = convertChildren(findChild(node, 'lim')).trim();
    return `${e}_{${lim}}`;
  }

  if (name === 'limupp') {
    const e = convertChildren(findChild(node, 'e')).trim();
    const lim = convertChildren(findChild(node, 'lim')).trim();
    return `${e}^{${lim}}`;
  }

  if (name === 'box' || name === 'e' || name === 'num' || name === 'den' || name === 'sup' || name === 'sub' || name === 'deg' || name === 'lim' || name === 'fname') {
    return convertChildren(node);
  }

  if (name.endsWith('pr') || name === 'rpr' || name === 'ctrlpr') {
    return '';
  }

  return convertChildren(node);
}

/**
 * Converts Word OMML XML (<m:oMath> / <m:oMathPara>) into KaTeX-compatible LaTeX.
 */
export function convertOmmlToLatex(rawOmml: string): string {
  const trimmed = (rawOmml || '').trim();
  if (!trimmed) return '';

  // Ensure standard Word namespaces exist so DOMParser parses standalone <m:oMath> pastes cleanly
  const wrapped = trimmed.includes('xmlns:m=')
    ? trimmed
    : `<root xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${trimmed}</root>`;

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(wrapped, 'text/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) {
      return mapUnicodeSymbols(trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    }
    const root = doc.documentElement;
    if (localName(root) === 'root') {
      const blocks = childElements(root)
        .map((el) => convertOmmlNode(el).trim())
        .filter(Boolean);
      return blocks.join(' ');
    }
    return convertOmmlNode(root).trim();
  } catch {
    return mapUnicodeSymbols(trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  }
}

export type MathSegment =
  | { kind: 'text'; value: string }
  | { kind: 'math'; tex: string; display: boolean };

/**
 * Tokenizes plain text + LaTeX ($$...$$, \[...\], $...$, \(...\)) + embedded OMML tags (<m:oMath...>).
 */
export function extractMixedMathSegments(input: string, extraOmml?: string | null): MathSegment[] {
  const segments: MathSegment[] = [];
  const raw = String(input || '');

  // Match OMML blocks, $$...$$, \[...\], \(...\), or $...$
  const pattern =
    /(<m:oMathPara[\s\S]*?<\/m:oMathPara>|<m:oMath[\s\S]*?<\/m:oMath>|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?:\\.|[^$\n])+?\$)/gi;

  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    if (match.index > lastIdx) {
      segments.push({ kind: 'text', value: raw.slice(lastIdx, match.index) });
    }
    const token = match[0];
    if (/^<m:oMathPara/i.test(token)) {
      const tex = convertOmmlToLatex(token);
      if (tex) segments.push({ kind: 'math', tex, display: true });
    } else if (/^<m:oMath/i.test(token)) {
      const tex = convertOmmlToLatex(token);
      if (tex) segments.push({ kind: 'math', tex, display: false });
    } else if (token.startsWith('$$') && token.endsWith('$$')) {
      segments.push({ kind: 'math', tex: token.slice(2, -2).trim(), display: true });
    } else if (token.startsWith('\\[') && token.endsWith('\\]')) {
      segments.push({ kind: 'math', tex: token.slice(2, -2).trim(), display: true });
    } else if (token.startsWith('\\(') && token.endsWith('\\)')) {
      segments.push({ kind: 'math', tex: token.slice(2, -2).trim(), display: false });
    } else if (token.startsWith('$') && token.endsWith('$')) {
      segments.push({ kind: 'math', tex: token.slice(1, -1).trim(), display: false });
    }
    lastIdx = pattern.lastIndex;
  }

  if (lastIdx < raw.length) {
    segments.push({ kind: 'text', value: raw.slice(lastIdx) });
  }

  if (extraOmml && extraOmml.trim()) {
    const tex = convertOmmlToLatex(extraOmml);
    if (tex) {
      segments.push({ kind: 'math', tex, display: true });
    }
  }

  return segments;
}
