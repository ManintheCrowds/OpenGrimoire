import { test, expect, type Page } from '@playwright/test';

const payload = '<img src=x onerror="window.__tooltipXss=1"><svg onload="window.__tooltipXss=1"></svg> "quotes" \'single\' & &amp;';

const fixture = {
  generated: '2026-12-23T15:00:00Z',
  sessionCount: 1,
  nodes: [
    {
      id: 'untrusted',
      group: payload,
      accessCount: 3,
      path: payload,
      layer: 'state',
      constraint: payload,
      grimoire_tags: [payload, 'second'],
    },
    { id: 'benign', group: 'core', accessCount: 2, path: 'vault/notes/benign.md', layer: 'state' },
  ],
  edges: [],
  chunkIndex: 0,
  chunkSize: 500,
  hasMoreNodes: false,
  hasMoreEdges: false,
};

async function expectTooltip(page: Page, id: string, heading: string, lines: string[]): Promise<void> {
  // The layout worker can redraw the graph and replace the tooltip after a hover.
  // Retry the whole hover and assertion sequence if that happens.
  await expect(async () => {
    const svg = page.getByTestId('brain-map-svg');
    // Compare attributes directly because the test data contains quotes and markup.
    const index = await svg.locator('.nodes circle').evaluateAll(
      (elements, wanted) => elements.findIndex((el) => el.getAttribute('data-node-id') === wanted),
      id,
    );
    expect(index).toBeGreaterThanOrEqual(0);
    await svg.locator('.nodes circle').nth(index).dispatchEvent('mouseover');

    const tooltip = page.locator('.brain-map-tooltip');
    await expect(tooltip).toBeVisible();
    const actual = await tooltip.evaluate((el) => ({
      className: el.className,
      heading: el.firstChild?.textContent,
      nodes: Array.from(el.childNodes).map((child) => ({
        type: child.nodeType,
        name: child.nodeName.toLowerCase(),
        text: child.nodeType === Node.TEXT_NODE ? child.textContent : null,
      })),
      elements: Array.from(el.querySelectorAll('*')).map((child) => ({
        name: child.tagName.toLowerCase(),
        attributes: child.attributes.length,
      })),
      headingChildren: Array.from(el.querySelector('strong')?.childNodes ?? []).map((child) => child.nodeType),
    }));
    expect(actual.className).toBe('brain-map-tooltip');
    expect(actual.heading).toBe(heading);
    expect(actual.headingChildren).toEqual([3]);
    expect(actual.nodes).toEqual([
      { type: 1, name: 'strong', text: null },
      ...lines.flatMap((line) => [
        { type: 1, name: 'br', text: null },
        { type: 3, name: '#text', text: line },
      ]),
    ]);
    expect(actual.elements).toEqual([
      { name: 'strong', attributes: 0 },
      ...lines.map(() => ({ name: 'br', attributes: 0 })),
    ]);
  }).toPass({ timeout: 15000 });
}

test('brain map tooltips render graph and evidence overlay data as literal text', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  await page.route('**/api/brain-map/graph**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture) }),
  );
  await page.route('**/api/admin/alignment-context**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: [
          { id: 'title', title: payload, linked_node_id: payload + ' linked' },
          { id: 'body', body: payload, linked_node_id: 'benign' },
        ],
      }),
    }),
  );

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/brain-map');
  const circles = page.getByTestId('brain-map-svg').locator('.nodes circle');
  await expect(circles).toHaveCount(2, { timeout: 20000 });
  await page.getByTestId('evidence-overlay-checkbox').check();
  await expect(circles).toHaveCount(5, { timeout: 20000 });

  await expectTooltip(page, 'untrusted', payload, [
    `Group: ${payload}`,
    'Access count: 3',
    'Layer: state',
    `Constraint: ${payload}`,
    `Tags: ${payload}, second`,
  ]);
  for (const id of ['title', 'body']) {
    await expectTooltip(page, `claim:alignment:${id}`, `claim:alignment:${id}`, [
      'Group: memory',
      'Access count: 1',
      'Layer: state',
      `Constraint: ${payload}`,
      'Provenance: handoff',
      'Insight: claim',
    ]);
  }
  await expectTooltip(page, payload + ' linked', payload + ' linked', [
    'Group: general',
    'Access count: 1',
    'Layer: state',
    'Provenance: handoff',
  ]);
  await expectTooltip(page, 'benign', 'vault/notes/benign.md', [
    'Group: core',
    'Access count: 2',
    'Layer: state',
  ]);

  expect(await page.evaluate(() => (window as Window & { __tooltipXss?: number }).__tooltipXss)).toBeUndefined();
  expect(dialogs).toEqual([]);
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
});
