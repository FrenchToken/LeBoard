// Module resolve hook for hot reload of the tool definitions (#515).
// A module loaded as `./tools-entry.mjs?v=<stamp>` passes its query to every relative import,
// so the whole definitions graph is loaded again as new module instances. Other modules are untouched.
export async function resolve(specifier, context, next) {
  const result = await next(specifier, context);
  if (!context.parentURL || !(specifier.startsWith('./') || specifier.startsWith('../'))) return result;
  const query = new URL(context.parentURL).search;
  if (!query.startsWith('?v=')) return result;
  const url = new URL(result.url);
  if (url.protocol !== 'file:') return result;
  url.search = query;
  return { ...result, url: url.href };
}
