import { parseMarkdown, type BlockNode, type InlineNode } from "../markdown-parser";

function renderInline(nodes: InlineNode[]) {
  return nodes.map((node) => {
    switch (node.type) {
      case "text":
        return node.value;
      case "code":
        return <code>{node.value}</code>;
      case "strong":
        return <strong>{renderInline(node.children)}</strong>;
      case "em":
        return <em>{renderInline(node.children)}</em>;
      case "link":
        return (
          <a href={node.href} target="_blank" rel="noopener noreferrer">
            {node.label}
          </a>
        );
    }
  });
}

function renderHeading(level: 1 | 2 | 3 | 4 | 5 | 6, children: InlineNode[]) {
  const content = renderInline(children);
  switch (level) {
    case 1:
      return <h1>{content}</h1>;
    case 2:
      return <h2>{content}</h2>;
    case 3:
      return <h3>{content}</h3>;
    case 4:
      return <h4>{content}</h4>;
    case 5:
      return <h5>{content}</h5>;
    case 6:
      return <h6>{content}</h6>;
  }
}

function renderBlocks(blocks: BlockNode[]) {
  return blocks.map((block) => {
    switch (block.type) {
      case "heading":
        return renderHeading(block.level, block.children);
      case "paragraph":
        return <p>{renderInline(block.children)}</p>;
      case "code":
        return (
          <pre class="md-code-block" data-lang={block.lang || undefined}>
            <code>{block.value}</code>
          </pre>
        );
      case "blockquote":
        return <blockquote>{renderBlocks(block.blocks)}</blockquote>;
      case "hr":
        return <hr />;
      case "list":
        return block.ordered ? (
          <ol>
            {block.items.map((item) => (
              <li>{renderInline(item)}</li>
            ))}
          </ol>
        ) : (
          <ul>
            {block.items.map((item) => (
              <li>{renderInline(item)}</li>
            ))}
          </ul>
        );
      case "table":
        return (
          <div class="md-table-wrap">
            <table>
              <thead>
                <tr>
                  {block.headers.map((cell) => (
                    <th>{renderInline(cell)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row) => (
                  <tr>
                    {row.map((cell) => (
                      <td>{renderInline(cell)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

export function renderMarkdownView(source: string) {
  const blocks = parseMarkdown(source);
  return <div class="md-body">{renderBlocks(blocks)}</div>;
}
