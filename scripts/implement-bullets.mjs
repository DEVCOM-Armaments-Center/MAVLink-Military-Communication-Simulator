// The bullets of each "How to Implement" list in a dialect services page, as plain text:
// links and emphasis stripped, a nested bullet folded into its parent.
export function implementBullets(markdown) {
  const out = [];
  let party;
  for (const line of markdown.split('\n')) {
    const heading = line.match(/^## How to Implement the (Payload Manager|Client) Interface/);
    if (heading) { party = heading[1]; continue; }
    if (line.startsWith('## ')) party = undefined;
    if (!party) continue;
    const item = line.match(/^(\s*)- (.*)$/);
    if (item && !item[1]) out.push({ party, text: plain(item[2]) });
    else if ((item || /^\s+\S/.test(line)) && out.length) out.at(-1).text += ` ${plain(item ? item[2] : line.trim())}`;
  }
  return out;
}

const plain = (s) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/`/g, '')
  .replace(/(^|[\s(])_([A-Z][^_]*?)_(?=[\s.,;:)]|$)/g, '$1$2').replace(/\s+/g, ' ').trim();
