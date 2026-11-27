export async function load(url, context, nextLoad) {
  if (/\.(webp|png|jpe?g|gif|svg)(\?.*)?$/i.test(url)) {
    return {
      format: "module",
      shortCircuit: true,
      source: 'export default "/stub-menu.webp";',
    };
  }
  return nextLoad(url, context);
}
