// Contract rules of audit_code (DESIGN.md §5, content/audit-rules.md) that need a little more
// than a line regex: boolean prop explosions, components that do not forward refs, system
// primitives re-styled with raw values. Still text-level, still never executed.
import type { VersionData } from '../catalog/store.js';
import { parseSource } from './source.js';
import type { Finding, SourceFile } from './static.js';

const fid = (parts: Array<string | number | undefined>): string => parts.filter((p) => p !== undefined && p !== '').join('|');
const RAW_VALUE = /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|\b\d+(?:\.\d+)?(?:px|rem|em)\b/i;

export function contractChecks(data: VersionData, files: SourceFile[]): Finding[] {
  const out: Finding[] = [];
  const pkg = data.manifest.package;
  const primitives = new Set(data.components.flatMap((c) => [c.exportName, ...c.subcomponents.flatMap((s) => (s.exportName ? [s.exportName] : []))]));
  const contract = `ds://${data.version}/guidelines/contract`;
  const cssFiles = files.filter((f) => /\.(css|scss|less)$/.test(f.path));

  for (const f of files) {
    if (!/\.(tsx|jsx|ts|js|mjs|mts)$/.test(f.path)) continue;
    const src = parseSource(f, pkg);
    if (src.isStories || src.isTest) continue;

    // Boolean explosion: three or more boolean props on one exported props interface.
    for (const i of src.interfaces) {
      const booleans = i.props.filter((p) => p.kind === 'boolean').map((p) => p.name);
      if (booleans.length >= 3) out.push({ check: 'contract', rule: 'contract/boolean-explosion', severity: 'warn', file: f.path, line: i.line, message: `${i.name} has ${booleans.length} boolean props (${booleans.join(', ')})`, fix: { hint: `collapse related booleans into one union prop, e.g. variant: '${booleans.slice(0, 3).map((b) => b.replace(/^is/, '').toLowerCase()).join("' | '")}'`, guideline: contract }, id: fid(['contract', 'boolean-explosion', f.path, i.name]) });
    }
    // Missing forwardRef: an exported component that renders a DOM element or a system primitive.
    for (const c of src.components) {
      if (!c.exported || c.forwardRef) continue;
      const rendersElement = Object.keys(src.tags).some((t) => /^[a-z]/.test(t) || primitives.has(t));
      if (!rendersElement) continue;
      out.push({ check: 'contract', rule: 'contract/missing-forward-ref', severity: 'warn', file: f.path, line: c.line, message: `${c.name} does not forward its ref`, fix: { hint: `export const ${c.name} = forwardRef<HTMLElement, ${c.propsType ?? `${c.name}Props`}>(function ${c.name}({ className, ...rest }, ref) { … }) — forward to the real element and spread rest`, guideline: contract }, id: fid(['contract', 'missing-forward-ref', f.path, c.name]) });
    }
    // Inline styles, whole-file so a style object over several lines still counts; `style={pill}`
    // resolves to a `const pill = { … }` in the same file.
    for (const use of inlineStyles(f.content)) {
      const { tag, line, column, body } = use;
      const appearance = appearanceKeys(body);
      if (primitives.has(tag)) {
        // Restyled primitive: a system component with an inline style carrying raw values.
        if (RAW_VALUE.test(body)) {
          out.push({ check: 'contract', rule: 'contract/restyled-primitive', severity: 'error', file: f.path, line, column, message: `<${tag}> re-styled inline with raw values (${squash(body)})`, fix: { hint: `use a ${tag} variant or size prop, or a var(--token); never restyle a primitive with raw values`, primitive: tag, guideline: contract, resource: componentUri(data, tag) }, id: fid(['contract', 'restyled-primitive', f.path, line, tag]) });
        } else if (appearance.length) {
          // Overridden primitive: tokens, but its colours, border or shape are no longer the component's own.
          out.push({ check: 'contract', rule: 'contract/overridden-primitive', severity: 'error', file: f.path, line, column, message: `<${tag}> has its ${appearance.join(', ')} overridden inline`, fix: { hint: `the component owns its colours and shape: pick the ${tag} variant that means this, or a different component; get_component ${tag} lists its variants`, primitive: tag, guideline: contract, resource: componentUri(data, tag) }, id: fid(['contract', 'overridden-primitive', f.path, line, tag]) });
        }
        continue;
      }
      // Hand-built pill: an inline <span> with its own fill and rounded corners is a Tag.
      if (tag === 'span' && primitives.has('Tag') && appearance.some((k) => /^background/.test(k)) && appearance.includes('borderRadius')) {
        const variant = body.match(/--bgColor-(success|danger|attention|accent)\b/)?.[1];
        out.push({ check: 'contract', rule: 'contract/hand-built-component', severity: 'error', file: f.path, line, column, message: `<span> styled as a pill (${appearance.join(', ')}) where Tag exists`, fix: { hint: `use <Tag${variant ? ` variant="${variant}"` : ''}> — import { Tag } from '${pkg}'; it is read-only without onRemove`, primitive: 'Tag', guideline: contract, resource: componentUri(data, 'Tag') }, id: fid(['contract', 'hand-built-component', f.path, line, 'Tag']) });
      }
    }
  }
  // Restyled primitive via CSS: a selector targeting the system's own class names with raw values.
  for (const f of cssFiles) {
    const lines = f.content.split(/\r?\n/);
    let selector: string | undefined;
    let selectorLine = 0;
    lines.forEach((line, i) => {
      const sel = line.match(/^\s*([^{}]*\.Tenet-[A-Za-z0-9_-]+[^{}]*)\{/);
      if (sel) { selector = sel[1]!.trim(); selectorLine = i + 1; return; }
      if (/\}/.test(line)) { selector = undefined; return; }
      if (selector && /:\s*[^;]*(#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|\b\d+(?:\.\d+)?(?:px|rem|em)\b)/i.test(line) && !/var\(--/.test(line)) {
        out.push({ check: 'contract', rule: 'contract/restyled-primitive', severity: 'error', file: f.path, line: i + 1, message: `${selector} (line ${selectorLine}) overrides a system primitive with a raw value: ${line.trim().slice(0, 60)}`, fix: { hint: 'do not target Tenet-* classes; use the component\'s variant/size props or wrap it', guideline: contract }, id: fid(['contract', 'restyled-primitive', f.path, i + 1]) });
      }
    });
  }
  return out;
}

const APPEARANCE = /^(color|background|backgroundColor|backgroundImage|border|borderColor|borderWidth|borderStyle|borderRadius|boxShadow|fill|stroke|fontSize|fontWeight|fontFamily)$/;
const squash = (body: string): string => body.replace(/\s+/g, ' ').trim().slice(0, 60);
const componentUri = (data: VersionData, name: string): string => `ds://${data.version}/components/${name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}`;

/** Top-level keys of a style object literal that change how a thing looks (not where it sits). */
function appearanceKeys(body: string): string[] {
  const keys = [...body.matchAll(/(?:^|[,{\n])\s*['"]?([A-Za-z]+)['"]?\s*:/g)].map((m) => m[1]!);
  return [...new Set(keys.filter((k) => APPEARANCE.test(k)))];
}

/** The `{ … }` that starts at `open`, braces balanced; strings are not special-cased (good enough for style objects). */
function balanced(src: string, open: number): string | undefined {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i);
  }
  return undefined;
}

/** Every `style={{ … }}` or `style={name}` (with `const name = { … }` in the file), and the tag it sits on. */
function inlineStyles(src: string): Array<{ tag: string; line: number; column: number; body: string }> {
  const named = new Map<string, string>();
  for (const m of src.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*\{/g)) {
    const body = balanced(src, m.index! + m[0].length - 1);
    if (body !== undefined) named.set(m[1]!, body);
  }
  const out: Array<{ tag: string; line: number; column: number; body: string }> = [];
  for (const m of src.matchAll(/\bstyle=\{(\{|\s*([A-Za-z_$][\w$]*)\s*\})/g)) {
    const body = m[1] === '{' ? balanced(src, m.index! + m[0].length - 1) : named.get(m[2]!);
    if (body === undefined) continue;
    const before = src.slice(0, m.index);
    const open = [...before.matchAll(/<([A-Za-z][A-Za-z0-9]*)(?:\.[A-Z][A-Za-z0-9]*)?\b/g)].pop();
    if (!open) continue;
    const upTo = src.slice(0, open.index);
    out.push({ tag: open[1]!, line: upTo.split('\n').length, column: open.index! - upTo.lastIndexOf('\n'), body });
  }
  return out;
}
