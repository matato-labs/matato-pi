import { expect, type Page } from '@playwright/test';

export async function borderless(page: Page) {
  const borders = await page.evaluate(() => {
    const context = document.createElement('canvas').getContext('2d')!;
    return Array.from(document.querySelectorAll('*'))
      .filter((node) => node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
      .filter((node) => node.getClientRects().length > 0)
      .flatMap((node) =>
        [null, '::before', '::after'].map((pseudo) => ({
          label: `${node.tagName}#${node.id}${pseudo ?? ''}: ${node.className}`,
          pseudo,
          style: getComputedStyle(node, pseudo),
        })),
      )
      .filter(
        ({ style }) =>
          style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0',
      )
      .filter(({ style, pseudo }) => !pseudo || !['none', 'normal'].includes(style.content))
      .filter(({ style }) => {
        const edge = ['top', 'right', 'bottom', 'left'].some((side) => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = style.getPropertyValue(`border-${side}-color`);
          context.fillRect(0, 0, 1, 1);
          return (
            parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0 &&
            context.getImageData(0, 0, 1, 1).data[3]! > 0
          );
        });
        return edge || style.borderImageSource !== 'none' || style.boxShadow.includes('inset');
      })
      .map(({ label }) => label);
  });
  // Focus outlines and SVG icon strokes are not surface borders.
  expect(borders, 'Visible borders, border images, or inset rules').toEqual([]);
}
