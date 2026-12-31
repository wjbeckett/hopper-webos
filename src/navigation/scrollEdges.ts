/** Which edges of a scroller have more content past them (#766). A pixel or two of slack covers rounding. */
export function scrollEdges(scrollTop: number, clientHeight: number, scrollHeight: number, slack = 2): { above: boolean; below: boolean } {
  return {
    above: scrollTop > slack,
    below: scrollTop + clientHeight < scrollHeight - slack,
  };
}

/** One D-pad step through a pane with nothing to focus: most of a page, as Android TV and tvOS do (#766). */
export function pageStep(clientHeight: number, direction: 1 | -1): number {
  return direction * Math.round(clientHeight * 0.85);
}
