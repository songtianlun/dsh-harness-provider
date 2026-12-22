/**
 * esbuild plugin standing in for the host's component library. The client loads it at module evaluation, so a browser
 * bundle that leaves it external throws before any test code runs.
 */
export const stubPrimitives = {
  name: 'stub-primitives',
  setup(build) {
    build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives(?:\/client)?$/ }, () => ({ path: 'stub', namespace: 'stub-primitives' }));
    build.onLoad({ filter: /.*/, namespace: 'stub-primitives' }, () => ({ loader: 'js', contents:
      'export const Button="button",Switch=()=>null,Tag="span",Tooltip=({children})=>children,IconInfoOutlineRegular=()=>null,MenuSurface="div",useDismissOnOutsidePointer=()=>{};' }));
  },
};
