/** Linear-time comparison; bounded excerpts keep large code articles usable. */
export function revisionDiff(before: string, after: string) {
  const oldLines = before.split('\n');
  const newLines = after.split('\n');
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++;
  let endOld = oldLines.length;
  let endNew = newLines.length;
  while (endOld > start && endNew > start && oldLines[endOld - 1] === newLines[endNew - 1]) { endOld--; endNew--; }
  const excerpt = (lines: string[], end: number) => {
    const changed = lines.slice(start, end);
    return changed.slice(0, 200).join('\n') + (changed.length > 200 ? `\n…另有 ${changed.length - 200} 行` : '');
  };
  return { removed: endOld - start, added: endNew - start, line: start + 1,
    before: excerpt(oldLines, endOld), after: excerpt(newLines, endNew) };
}
