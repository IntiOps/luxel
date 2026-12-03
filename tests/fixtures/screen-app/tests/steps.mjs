// Runs the steps of a case (cases.mjs) on a page of @luxel-framework/cli/test.
export async function runSteps(steps, { open, t }) {
  let page;
  for (const step of steps) {
    if (step.open) {
      if (page) await page.goto(step.open);
      else page = await open(step.open);
    } else if (step.fill) {
      page.fill(step.fill);
    } else if (step.press) {
      await page.press(step.press);
    } else if (step.pressIn) {
      await page.pressIn(step.pressIn.collection, step.pressIn.row, step.pressIn.action);
    } else if (step.expect) {
      const { screen, title, status, text = {}, field = {}, rows = {} } = step.expect;
      if (screen !== undefined) t.equal(page.screen, screen);
      if (title !== undefined) t.equal(page.title, title);
      if (status !== undefined) t.equal(page.status(), status);
      for (const [id, value] of Object.entries(text)) t.equal(page.text(id), value);
      for (const [label, value] of Object.entries(field)) t.equal(page.field(label).value, value);
      for (const [label, expected] of Object.entries(rows)) {
        const shown = page.rows(label);
        // Each row is compared on the cells the case lists (a date cell changes with the day).
        t.deepEqual(shown.map((row, index) => row.cells.slice(0, expected[index]?.length ?? row.cells.length)), expected);
      }
    } else {
      throw new Error(`unknown step ${JSON.stringify(step)}`);
    }
  }
  page?.close();
}
