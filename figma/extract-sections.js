/**
 * Figma MCP extractor — run this as the `code` of a `use_figma` call, with FRAME_ID
 * replaced by the screen's nodeId (from scripts/manifest.config.json). It returns the
 * frame's direct children as [{name, y}]; gen-manifest.mjs applies the section rule.
 *
 * Deliberately contains NO section names and NO project specifics — only "list this
 * frame's children". The names come from the file, so renaming a frame in Figma and
 * re-running is all it takes to move the manifest. Save the JSON it returns to
 * scripts/.cache/<screen>.figma.json, then `node scripts/gen-manifest.mjs <screen>`.
 */
const frame = await figma.getNodeByIdAsync('FRAME_ID');
if (!frame || !('children' in frame)) return '[]';
return JSON.stringify(frame.children.map((c) => ({ name: c.name, y: Math.round(c.y) })));
