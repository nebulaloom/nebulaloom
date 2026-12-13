// Lazy client-side enhancer that upgrades `[data-math]` (LaTeX -> KaTeX)
// and `.doc-mermaid-block` / Mermaid `<pre>` blocks (-> interactive SVG diagrams)
// with ZERO cold-boot bundle overhead (katex & mermaid load dynamically on demand).

const MERMAID_HEADER_RE =
  /^\s*(?:flowchart|graph|sequenceDiagram|stateDiagram(?:-v2)?|classDiagram|erDiagram|gantt|pie|mindmap|timeline|journey|gitGraph|quadrantChart|xychart-beta)\b/m;

let katexLoader: Promise<typeof import('katex')> | null = null;
let mermaidLoader: Promise<typeof import('mermaid')> | null = null;
let lastMermaidTheme: 'dark' | 'light' | null = null;
let mermaidRenderSeq = 0;

async function loadKatex(): Promise<typeof import('katex')> {
  if (!katexLoader) {
    katexLoader = Promise.all([
      import('katex'),
      // @ts-expect-error Vite bundles CSS side-effect dynamic imports into the lazy chunk
      import('katex/dist/katex.min.css'),
    ]).then(([mod]) => mod);
  }
  return katexLoader;
}

async function loadMermaid(theme: 'dark' | 'light'): Promise<typeof import('mermaid').default> {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid');
  }
  const mod = await mermaidLoader;
  const mermaid = mod.default;
  if (lastMermaidTheme !== theme) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: theme === 'light' ? 'default' : 'dark',
      fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
      flowchart: {
        htmlLabels: true,
        useMaxWidth: true,
        curve: 'basis',
      },
      sequence: {
        useMaxWidth: true,
      },
      themeVariables:
        theme === 'dark'
          ? {
              darkMode: true,
              background: '#0b1120',
              primaryColor: '#312e81',
              primaryTextColor: '#f1f5f9',
              primaryBorderColor: '#6366f1',
              lineColor: '#818cf8',
              secondaryColor: '#1e293b',
              tertiaryColor: '#0f172a',
              textColor: '#e2e8f0',
              mainBkg: '#1e293b',
              nodeBorder: '#6366f1',
              clusterBkg: '#0f172a',
              clusterBorder: '#334155',
              edgeLabelBackground: '#0f172a',
            }
          : undefined,
    });
    lastMermaidTheme = theme;
  }
  return mermaid;
}

export function detectActiveDocTheme(): 'dark' | 'light' {
  if (typeof document === 'undefined') return 'dark';
  const attr = document.documentElement.getAttribute('data-theme');
  return attr === 'light' || attr === 'warm' ? 'light' : 'dark';
}

/**
 * Strips transient KaTeX HTML spans & Mermaid SVG previews from a contentEditable DOM
 * snapshot before persisting, preserving compact semantic `[data-math]` and `<pre data-lang="mermaid">` markup.
 */
export function stripTransientRichWidgets(container: HTMLElement): string {
  const clone = container.cloneNode(true) as HTMLElement;

  clone.querySelectorAll<HTMLElement>('[data-math]').forEach((el) => {
    const tex = el.getAttribute('data-math') ?? el.textContent ?? '';
    el.removeAttribute('data-katex-rendered');
    el.textContent = tex;
  });

  clone.querySelectorAll<HTMLElement>('.doc-mermaid-block').forEach((el) => {
    const src =
      el.getAttribute('data-mermaid') ??
      el.querySelector('code')?.textContent ??
      '';
    el.removeAttribute('data-mermaid-rendered');
    el.removeAttribute('data-view');
    el.innerHTML = '';
    const pre = document.createElement('pre');
    pre.setAttribute('data-lang', 'mermaid');
    const code = document.createElement('code');
    code.className = 'language-mermaid';
    code.textContent = src;
    pre.appendChild(code);
    el.appendChild(pre);
  });

  return clone.innerHTML;
}

/**
 * Progressively enhances LaTeX Math (`[data-math]`) via KaTeX and Mermaid diagrams
 * (`.doc-mermaid-block` or legacy Mermaid `<pre><code>`) via Mermaid SVG inside `container`.
 */
export async function enhanceDocRichElements(
  container: HTMLElement | null,
  options?: { theme?: 'dark' | 'light'; signal?: { cancelled: boolean } }
): Promise<void> {
  if (!container) return;
  const theme = options?.theme ?? detectActiveDocTheme();
  const isCancelled = () => Boolean(options?.signal?.cancelled) || !container.isConnected;

  // 1. Enhance LaTeX Math elements via lazy-loaded KaTeX
  const mathEls = Array.from(container.querySelectorAll<HTMLElement>('[data-math]'));
  if (mathEls.length > 0) {
    try {
      const katexMod = await loadKatex();
      const katex = katexMod.default ?? katexMod;
      if (isCancelled()) return;
      for (const el of mathEls) {
        const tex = (el.getAttribute('data-math') ?? '').trim();
        if (!tex) continue;
        if (el.getAttribute('data-katex-rendered') === tex && el.querySelector('.katex')) {
          continue;
        }
        const displayMode =
          el.getAttribute('data-display') === 'true' || el.classList.contains('doc-math-block');
        el.setAttribute('contenteditable', 'false');
        katex.render(tex, el, {
          displayMode,
          throwOnError: false,
          strict: false,
          trust: false,
          output: 'html',
        });
        el.setAttribute('data-katex-rendered', tex);
      }
    } catch {
      // Fallback: raw LaTeX text remains readable
    }
  }

  if (isCancelled()) return;

  // 2. Wrap any legacy bare `<pre><code>flowchart TD...</code></pre>` into `.doc-mermaid-block`
  const barePres = Array.from(container.querySelectorAll<HTMLElement>('pre')).filter(
    (pre) => !pre.closest('.doc-mermaid-block')
  );
  for (const pre of barePres) {
    const lang = (pre.getAttribute('data-lang') ?? '').toLowerCase();
    const codeText = (pre.querySelector('code')?.textContent ?? pre.textContent ?? '').trim();
    if (!codeText) continue;
    if (lang === 'mermaid' || (!lang && MERMAID_HEADER_RE.test(codeText))) {
      const wrapper = document.createElement('div');
      wrapper.className = 'doc-mermaid-block';
      wrapper.setAttribute('data-mermaid', codeText);
      wrapper.setAttribute('data-lang', 'mermaid');
      wrapper.setAttribute('contenteditable', 'false');
      pre.parentNode?.insertBefore(wrapper, pre);
      wrapper.appendChild(pre);
    }
  }

  // 3. Render Mermaid blocks into responsive theme-aware SVG with source toggle
  const mermaidBlocks = Array.from(container.querySelectorAll<HTMLElement>('.doc-mermaid-block'));
  if (mermaidBlocks.length === 0) return;

  try {
    const mermaid = await loadMermaid(theme);
    if (isCancelled()) return;

    for (const block of mermaidBlocks) {
      if (isCancelled()) return;
      const src = (
        block.getAttribute('data-mermaid') ??
        block.querySelector('code')?.textContent ??
        ''
      ).trim();
      if (!src) continue;

      const cacheKey = `${theme}:${src}`;
      if (block.getAttribute('data-mermaid-rendered') === cacheKey && block.querySelector('.doc-mermaid-svg svg')) {
        continue;
      }

      block.setAttribute('contenteditable', 'false');
      const pre = block.querySelector<HTMLElement>('pre');

      // Remove stale preview/error nodes before re-rendering
      block.querySelectorAll('.doc-mermaid-stage, .doc-mermaid-err').forEach((n) => n.remove());

      const renderId = `nl_mmd_${++mermaidRenderSeq}_${Math.random().toString(36).slice(2, 7)}`;
      try {
        const { svg } = await mermaid.render(renderId, src);
        if (isCancelled()) return;

        const stage = document.createElement('div');
        stage.className = 'doc-mermaid-stage';
        stage.setAttribute('contenteditable', 'false');

        const header = document.createElement('div');
        header.className = 'doc-mermaid-bar';

        const badge = document.createElement('span');
        badge.className = 'doc-mermaid-badge';
        badge.textContent = 'Mermaid';

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'doc-mermaid-toggle';
        toggleBtn.textContent = '源码 / Source';

        header.appendChild(badge);
        header.appendChild(toggleBtn);

        const svgHost = document.createElement('div');
        svgHost.className = 'doc-mermaid-svg';
        svgHost.innerHTML = svg;

        stage.appendChild(header);
        stage.appendChild(svgHost);

        block.insertBefore(stage, block.firstChild);
        if (pre) pre.style.display = 'none';
        block.setAttribute('data-view', 'diagram');
        block.setAttribute('data-mermaid-rendered', cacheKey);

        toggleBtn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const showingSource = block.getAttribute('data-view') === 'source';
          if (showingSource) {
            block.setAttribute('data-view', 'diagram');
            svgHost.style.display = '';
            if (pre) pre.style.display = 'none';
            toggleBtn.textContent = '源码 / Source';
          } else {
            block.setAttribute('data-view', 'source');
            svgHost.style.display = 'none';
            if (pre) pre.style.display = '';
            toggleBtn.textContent = '图表 / Diagram';
          }
        });
      } catch (err) {
        // Keep raw code visible and append a subtle syntax hint (e.g. while user is mid-edit)
        if (pre) pre.style.display = '';
        const errEl = document.createElement('div');
        errEl.className = 'doc-mermaid-err';
        const msg = err instanceof Error ? err.message : String(err);
        errEl.textContent = `Mermaid 语法渲染失败：${msg.split('\n')[0]}`;
        block.appendChild(errEl);
        // Clean up any stray mermaid error container appended to document.body
        document.getElementById(`d${renderId}`)?.remove();
      }
    }
  } catch {
    // Fallback: raw <pre> mermaid code remains visible
  }
}
