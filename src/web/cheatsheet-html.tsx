import { renderToStaticMarkup } from 'react-dom/server';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { languageOf, renderMermaid, svgToDataUri } from './diagram';

const STYLE = `
*{box-sizing:border-box}body{margin:0;color:#1f201d;background:#fff;font:15px/1.65 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
main{max-width:980px;margin:auto;padding:40px 24px 64px}h1{font-size:26px;line-height:1.3;margin:0 0 28px}h2{font-size:20px;margin:30px 0 12px}h3,h4,h5,h6{font-size:16px;margin:22px 0 8px}
p,ul,ol{margin:8px 0}li+li{margin-top:4px}a{color:#1b6e66}pre{overflow-x:auto;padding:14px;background:#f2f5f2;border-radius:8px;line-height:1.5}code{font-family:ui-monospace,monospace;font-size:.9em}p code,li code{padding:2px 4px;background:#f2f5f2}
table{border-collapse:collapse;display:block;overflow-x:auto}th,td{padding:7px 12px;border-bottom:1px solid #d3d8d2;text-align:left}blockquote{margin:12px 0;padding:4px 16px;border-left:3px solid #1b6e66}img{max-width:100%;height:auto}figure{margin:16px 0;overflow:auto}figcaption{font-size:13px;color:#5e605b}
@media(max-width:600px){main{padding:24px 16px}h1{font-size:23px}}@media print{main{max-width:none;padding:0}pre,figure{break-inside:avoid}h2,h3,h4{break-after:avoid}a{color:inherit}}`;

type CodeNode = { type: string; value?: string; tagName?: string; properties?: { className?: unknown }; children?: CodeNode[] };

function textOf(node: CodeNode): string {
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(textOf).join('');
}

/**
 * 将同一份 Markdown 渲染成独立 HTML；图解变成内嵌图片，正文不执行脚本。
 *
 * Args:
 *   title: 速查表所属的主题名称。
 *   markdown: 与 Markdown 下载共用的完整正文。
 * Returns:
 *   可断网阅读的 HTML 文件内容。
 */
export async function cheatsheetHtml(title: string, markdown: string): Promise<string> {
  const diagrams = new Map<string, { language: string; uri: string | null }>();
  const components: Components = {
    pre({ node, children }) {
      const code = (node as CodeNode | undefined)?.children?.[0];
      const language = languageOf(code?.properties?.className);
      if (code?.type === 'element' && code.tagName === 'code' && (language === 'svg' || language === 'mermaid')) {
        const source = textOf(code);
        const diagram = diagrams.get(source);
        if (!diagram) diagrams.set(source, { language, uri: null });
        if (diagram?.uri) return <figure><img src={diagram.uri} alt="知识图解" /></figure>;
        if (diagram) return <figure><figcaption>这张图解没能渲染，下面保留原始内容。</figcaption><pre>{children}</pre></figure>;
      }
      return <pre>{children}</pre>;
    },
    // 与应用内一致，不让模型生成的外部地址在下载文件打开时发起请求。
    img({ alt }) {
      return <span>{alt ?? '图片未加载'}</span>;
    },
    a({ href, children }) {
      return <a href={href} rel="noreferrer">{children}</a>;
    },
  };
  const body = () => <Markdown components={components} remarkPlugins={[remarkGfm]}>{markdown}</Markdown>;
  // 用同一个 Markdown 解析器发现图解，避免另写一套代码块解析规则。
  renderToStaticMarkup(body());
  for (const [source, diagram] of diagrams) {
    try {
      const svg = diagram.language === 'mermaid' ? await renderMermaid(source) : source;
      diagram.uri = svgToDataUri(svg);
    } catch {
      // 无法渲染时仍保留原始代码，用户可以离线查看完整内容。
      diagram.uri = null;
    }
  }
  return '<!doctype html>\n' + renderToStaticMarkup(
    <html lang="zh-CN">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta httpEquiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" />
        <title>{`${title} · 速查表`}</title>
        <style>{STYLE}</style>
      </head>
      <body><main>{body()}</main></body>
    </html>,
  );
}
