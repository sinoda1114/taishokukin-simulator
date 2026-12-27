import { expect, test, type Page } from "@playwright/test";

async function startFromInputs(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "自分で入力する" }).click();
  await expect(page.getByRole("heading", { name: "入力" })).toBeVisible();
}

async function openCompanyDetails(page: Page) {
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page.getByRole("heading", { name: "会社の退職金はありますか" })).toBeVisible();
  await expect(page.getByRole("button", { name: "ある", pressed: true })).toBeVisible();
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page.getByRole("heading", { name: "会社の退職金について教えてください" })).toBeVisible();
}

async function completeSampleHearing(page: Page) {
  await expect(page.getByRole("heading", { name: "生年月を選んでください" })).toBeVisible();
  await openCompanyDetails(page);
  await expect(page.getByText("受取年は 2025年です")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "受取年齢" })).toHaveValue("60歳");
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page.getByRole("heading", { name: "iDeCo か企業型 DC の一時金はありますか" })).toBeVisible();
  await expect(page.getByRole("button", { name: "ある", pressed: true })).toBeVisible();
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(
    page.getByRole("heading", { name: "iDeCo か企業型 DC の一時金について教えてください" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page.getByRole("heading", { name: "ほかに退職手当はありますか" })).toBeVisible();
  await expect(page.getByRole("button", { name: "ない", pressed: true })).toBeVisible();
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page.getByRole("heading", { name: "受け取る順の比較を見ますか" })).toBeVisible();
  await expect(page.getByRole("button", { name: "先後の比較", pressed: true })).toBeVisible();
  await page.getByRole("button", { name: "結果を見る" }).click();
}

test("disclaimer, default calc, three patterns, and share URL", async ({ page }) => {
  await startFromInputs(page);
  await expect(page.getByRole("heading", { name: "退職金シミュレーター" })).toBeVisible();
  await expect(page.getByText("税務助言ではありません", { exact: true })).toBeVisible();
  await expect(page.getByText("合計税額")).toBeVisible();
  await expect(page.getByText("1,861,869円").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "同時 / 退職金先 / iDeCo先" })).toBeVisible();
  await page.getByRole("button", { name: "共有 URL を作る" }).click();
  await expect(page.getByText("共有 URL:")).toBeVisible();
  const href = await page.locator(".share a").getAttribute("href");
  expect(href).toMatch(/\/s\//);
  await page.goto(href!);
  await expect(page.getByText("1,861,869円").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "入力" })).toBeVisible();
  await expect(page.getByRole("button", { name: "自分で入力する" })).toHaveCount(0);
});

test("hearing is first and skip keeps the open-moment tax", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "生年月を選んでください" })).toBeVisible();
  await expect(page.getByText("合計税額")).toHaveCount(0);
  await page.getByRole("button", { name: "自分で入力する" }).click();
  await expect(page.getByText("1,861,869円").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "質問に戻る" })).toBeVisible();
});

test("hearing answers land on the current results screen", async ({ page }) => {
  await page.goto("/");
  await completeSampleHearing(page);
  await expect(page.getByText("合計税額")).toBeVisible();
  await expect(page.getByText("1,861,869円").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "同時 / 退職金先 / iDeCo先" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "生年", exact: true })).toHaveValue("1965年");
  await expect(page.getByLabel("見込み受取額（円）").first()).toHaveValue("20,000,000");
  await expect(page.getByRole("button", { name: "共有 URL を作る" })).toBeVisible();
  await page.getByRole("button", { name: "質問に戻る" }).click();
  await expect(page.getByRole("heading", { name: "生年月を選んでください" })).toBeVisible();
});

test("375px heading and share button stay on screen", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await startFromInputs(page);
  const heading = page.getByRole("heading", { name: "退職金シミュレーター" });
  await expect(heading).toBeVisible();
  const headingBox = await heading.boundingBox();
  expect(headingBox).not.toBeNull();
  expect(headingBox!.x).toBeGreaterThanOrEqual(0);
  expect(headingBox!.x + headingBox!.width).toBeLessThanOrEqual(376);
  const share = page.getByRole("button", { name: "共有 URL を作る" });
  await share.scrollIntoViewIfNeeded();
  await expect(share).toBeVisible();
  const shareBox = await share.boundingBox();
  expect(shareBox).not.toBeNull();
  expect(shareBox!.width).toBeGreaterThan(80);
  expect(shareBox!.x + shareBox!.width).toBeLessThanOrEqual(376);
});

test("375px visible text is at least 11px and skip link reaches results", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await startFromInputs(page);
  const skip = page.getByRole("link", { name: "結果を見る" });
  await expect(skip).toBeVisible();
  await skip.click();
  await expect(page.locator("#results")).toBeInViewport();

  const tooSmall = await page.evaluate(() => {
    const bad: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode();
    while (node) {
      const el = node as HTMLElement;
      const style = getComputedStyle(el);
      node = walker.nextNode();
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
      const hasOwnText = [...el.childNodes].some(
        (child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim(),
      );
      if (!hasOwnText) continue;
      const size = parseFloat(style.fontSize);
      if (Number.isFinite(size) && size < 11) {
        bad.push(`${el.tagName.toLowerCase()}:${size}px:${el.textContent?.trim().slice(0, 24)}`);
      }
    }
    return bad;
  });
  expect(tooSmall).toEqual([]);
});

test("375px hearing question stays in the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  const heading = page.getByRole("heading", { name: "生年月を選んでください" });
  await expect(heading).toBeVisible();
  const box = await heading.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(376);
  const skip = page.getByRole("button", { name: "自分で入力する" });
  await skip.scrollIntoViewIfNeeded();
  const skipBox = await skip.boundingBox();
  expect(skipBox).not.toBeNull();
  expect(skipBox!.x + skipBox!.width).toBeLessThanOrEqual(376);
});

test("privacy and missing share have no results jump", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/privacy");
  await expect(page.getByRole("link", { name: "結果を見る" })).toHaveCount(0);
  await page.goto("/s/does-not-exist");
  await expect(page.getByRole("link", { name: "結果を見る" })).toHaveCount(0);
});

test("375px DC benefit header stays in the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await startFromInputs(page);
  const kind = page.getByRole("textbox", { name: "手当 2" });
  await kind.scrollIntoViewIfNeeded();
  const kindBox = await kind.boundingBox();
  expect(kindBox).not.toBeNull();
  expect(kindBox!.x).toBeGreaterThanOrEqual(0);
  expect(kindBox!.x + kindBox!.width).toBeLessThanOrEqual(376);
  const remove = page.getByRole("button", { name: "手当 2 を削除" });
  await expect(remove).toBeVisible();
  const removeBox = await remove.boundingBox();
  expect(removeBox).not.toBeNull();
  expect(removeBox!.x + removeBox!.width).toBeLessThanOrEqual(376);
});

test("primary controls keep a visible focus ring", async ({ page }) => {
  await startFromInputs(page);
  const share = page.getByRole("button", { name: "共有 URL を作る" });
  await share.evaluate((el) => {
    (el as HTMLElement).focus({ focusVisible: true } as FocusOptions);
  });
  const ring = await share.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      boxShadow: style.boxShadow,
    };
  });
  const hasOutline = ring.outlineStyle !== "none" && ring.outlineWidth !== "0px";
  const hasShadow = ring.boxShadow !== "none";
  expect(hasOutline || hasShadow).toBeTruthy();
});

test("hearing uses pickers only and blocks empty age", async ({ page }) => {
  await page.goto("/");
  await openCompanyDetails(page);
  await expect(page.getByRole("textbox", { name: "勤続年数" })).toHaveCount(1);
  await expect(page.getByRole("textbox", { name: "勤続年数" })).toHaveValue("30年");
  await expect(page.getByRole("textbox", { name: "勤続年数の選択" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "受取年齢" })).toHaveCount(1);
  await expect(page.getByRole("textbox", { name: "受取年齢" })).toHaveValue("60歳");
  await expect(page.getByRole("textbox", { name: "受取年齢の選択" })).toHaveCount(0);
  const serviceField = page.locator(".picker-field").filter({ has: page.getByText("勤続年数", { exact: true }) });
  await expect(serviceField.locator("input:visible")).toHaveCount(1);
  const serviceBox = await serviceField.boundingBox();
  expect(serviceBox).not.toBeNull();
  expect(serviceBox!.height).toBeLessThan(100);
  await expect(page.getByLabel("見込み受取額（円）")).toBeVisible();
  await page.getByRole("button", { name: "受取年齢を消す" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page.getByText("受取年齢を入れてください", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "iDeCo か企業型 DC の一時金はありますか" })).toHaveCount(0);
});

test("skip shows pattern bars and a search line", async ({ page }) => {
  await startFromInputs(page);
  await expect(page.getByRole("img", { name: "3パターンの税額比較" })).toBeVisible();
  await expect(page.locator(".bar-fill.is-best")).toHaveCount(1);
  await expect(page.getByRole("img", { name: /税額の折れ線/ })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "控除（調整前）" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "受取年", exact: true })).toHaveCount(1);
  await expect(page.getByText("改正前に固定", { exact: true })).toBeVisible();
  await expect(page.getByText("改正後に固定", { exact: true })).toBeVisible();
});

test("375px bars and search line stay on screen", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await startFromInputs(page);
  const bars = page.getByRole("img", { name: "3パターンの税額比較" });
  await bars.scrollIntoViewIfNeeded();
  const barBox = await bars.boundingBox();
  expect(barBox).not.toBeNull();
  expect(barBox!.x).toBeGreaterThanOrEqual(0);
  expect(barBox!.x + barBox!.width).toBeLessThanOrEqual(376);
  const fillBox = await page.locator(".bar-fill.is-best").boundingBox();
  expect(fillBox).not.toBeNull();
  expect(fillBox!.width).toBeGreaterThan(24);
  expect(fillBox!.height).toBeGreaterThanOrEqual(12);
  const line = page.getByRole("img", { name: /税額の折れ線/ });
  await line.scrollIntoViewIfNeeded();
  const lineBox = await line.boundingBox();
  expect(lineBox).not.toBeNull();
  expect(lineBox!.x).toBeGreaterThanOrEqual(0);
  expect(lineBox!.x + lineBox!.width).toBeLessThanOrEqual(376);
  expect(lineBox!.height).toBeGreaterThan(80);
});

test("375px year picker stays in the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  const picker = page.getByRole("textbox", { name: "生年" });
  await picker.click();
  await picker.fill("1965");
  const option = page.getByRole("option", { name: "1965年" });
  await expect(option).toBeVisible();
  const box = await option.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(376);
  await picker.fill("2000");
  const far = page.getByRole("option", { name: "2000年" });
  await expect(far).toBeVisible();
  const farBox = await far.boundingBox();
  expect(farBox).not.toBeNull();
  expect(farBox!.x + farBox!.width).toBeLessThanOrEqual(376);
});

test("typing into a filled year picker jumps to that year", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  const picker = page.getByRole("textbox", { name: "生年" });
  await expect(picker).toHaveValue("1965年");
  await picker.click();
  await picker.pressSequentially("2000");
  const far = page.getByRole("option", { name: "2000年" });
  await expect(far).toBeVisible();
  const farBox = await far.boundingBox();
  expect(farBox).not.toBeNull();
  expect(farBox!.x + farBox!.width).toBeLessThanOrEqual(376);
  await picker.press("Enter");
  await expect(picker).toHaveValue("2000年");
});

test("choosing 11月 keeps 11, not the typed 1", async ({ page }) => {
  await page.goto("/");
  const month = page.getByRole("textbox", { name: "生月" });
  await month.click();
  await month.pressSequentially("1");
  await page.getByRole("option", { name: "11月" }).click();
  await expect(month).toHaveValue("11月");
});

test("re-picking the current month after a prefix keeps the month", async ({ page }) => {
  await page.goto("/");
  const month = page.getByRole("textbox", { name: "生月" });
  await month.click();
  await month.fill("11");
  await page.getByRole("option", { name: "11月" }).click();
  await expect(month).toHaveValue("11月");
  await month.click();
  await month.pressSequentially("1");
  await page.getByRole("option", { name: "11月" }).click();
  await expect(month).toHaveValue("11月");
});

test("typed year commits when the next step is opened", async ({ page }) => {
  await page.goto("/");
  const picker = page.getByRole("textbox", { name: "生年" });
  await picker.click();
  await picker.pressSequentially("2000");
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "戻る" }).click();
  await expect(page.getByRole("textbox", { name: "生年" })).toHaveValue("2000年");
});

test("company age picker opens at 60 and hides ages under 60", async ({ page }) => {
  await page.goto("/");
  await openCompanyDetails(page);
  const age = page.getByRole("textbox", { name: "受取年齢" });
  await expect(age).toHaveValue("60歳");
  await age.click();
  await expect(page.getByRole("option").first()).toHaveText("60歳");
  await expect(page.getByRole("option", { name: "3歳", exact: true })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "40歳", exact: true })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "59歳", exact: true })).toHaveCount(0);
  await age.fill("3");
  await expect(page.getByRole("option", { name: "3歳", exact: true })).toHaveCount(0);
  await expect(page.getByText("3歳の誕生日")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(age).toHaveValue("60歳");
  await expect(page.getByText("受取年は 2025年です")).toBeVisible();
});

test("DC age picker does not offer an age under 60", async ({ page }) => {
  await page.goto("/");
  await openCompanyDetails(page);
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  const age = page.getByRole("textbox", { name: "受取年齢" });
  await expect(age).toHaveValue("60歳");
  await age.click();
  await expect(page.getByRole("option").first()).toHaveText("60歳");
  await expect(page.getByRole("option", { name: "59歳" })).toHaveCount(0);
  await age.fill("59");
  await expect(page.getByRole("option", { name: "59歳" })).toHaveCount(0);
});

test("intervals can be added and survive a return to the questions", async ({ page }) => {
  await startFromInputs(page);
  await page.getByRole("checkbox", { name: "勤続期間を年月で入れる" }).first().check();
  await expect(page.getByText("区間 1")).toBeVisible();
  await page.getByRole("button", { name: "区間を追加" }).first().click();
  await expect(page.getByText("区間 2")).toBeVisible();
  await page.getByRole("button", { name: "質問に戻る" }).click();
  await completeSampleHearing(page);
  await expect(page.getByText("区間 1")).toBeVisible();
  await expect(page.getByText("区間 2")).toBeVisible();
  await page.getByRole("button", { name: "区間 2 を削除" }).click();
  await expect(page.getByText("区間 2")).toHaveCount(0);
});

test("contribution end stays at or before the receipt age", async ({ page }) => {
  await startFromInputs(page);
  const end = page.getByRole("textbox", { name: "拠出終了年齢（任意）" });
  await end.scrollIntoViewIfNeeded();
  await expect(page.getByText("拠出終了は受取年齢以前です")).toBeVisible();
  await end.click();
  await expect(page.getByRole("option", { name: "60歳" })).toBeVisible();
  await expect(page.getByRole("option", { name: "61歳" })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "70歳" })).toHaveCount(0);
});

test("a DC received in a past year stays received after returning to the questions", async ({ page }) => {
  await startFromInputs(page);
  const companyAge = page.getByRole("textbox", { name: "受取年齢" }).first();
  await companyAge.click();
  await companyAge.fill("65");
  await page.getByRole("option", { name: "65歳" }).click();
  const search = page.getByRole("checkbox", { name: /受取年を探索する/ });
  await search.uncheck();
  await expect(page.getByText(/^推奨案/)).toHaveCount(0);
  await page.getByRole("button", { name: "質問に戻る" }).click();
  for (let step = 0; step < 6; step += 1) {
    await page.getByRole("button", { name: "次へ" }).click();
  }
  const receivedNote = page.getByText(/DC は2025年に受取済みとして扱い/);
  await expect(receivedNote).toBeVisible();
  await page.getByRole("button", { name: "同時受取" }).click();
  await expect(receivedNote).toHaveCount(0);
  await page.getByRole("button", { name: "先後の比較" }).click();
  await expect(receivedNote).toBeVisible();
  await page.getByRole("button", { name: "結果を見る" }).click();
  await expect(search).not.toBeChecked();
  await expect(page.getByText(/^推奨案/)).toHaveCount(0);
});

test("simultaneous receipt shows the shared age before the result", async ({ page }) => {
  await page.goto("/");
  await openCompanyDetails(page);
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  const dcAge = page.getByRole("textbox", { name: "受取年齢" });
  await dcAge.click();
  await dcAge.fill("62");
  await page.getByRole("option", { name: "62歳" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "同時受取" }).click();
  await expect(page.getByText("会社も DC も、62歳（2027年）で受け取ります。")).toBeVisible();
  await page.getByRole("button", { name: "結果を見る" }).click();
  await expect(page.getByText("2027年").first()).toBeVisible();
});

test("leaving simultaneous receipt restores the company age", async ({ page }) => {
  await page.goto("/");
  await openCompanyDetails(page);
  const companyAge = page.getByRole("textbox", { name: "受取年齢" });
  await companyAge.click();
  await companyAge.fill("65");
  await page.getByRole("option", { name: "65歳" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  const dcAge = page.getByRole("textbox", { name: "受取年齢" });
  await dcAge.click();
  await dcAge.fill("70");
  await page.getByRole("option", { name: "70歳" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "同時受取" }).click();
  await expect(page.getByText("会社も DC も、70歳（2035年）で受け取ります。")).toBeVisible();
  await page.getByRole("button", { name: "先後の比較" }).click();
  await expect(page.getByText("会社は65歳、DC は70歳のまま比べます。")).toBeVisible();
  await page.getByRole("button", { name: "結果を見る" }).click();
  await expect(page.getByText("2030年").first()).toBeVisible();
  await expect(page.getByText("2035年").first()).toBeVisible();
});

test("hearing keeps the month-based DC age floor when intervals remain", async ({ page }) => {
  await startFromInputs(page);
  await page.getByRole("checkbox", { name: "勤続期間を年月で入れる" }).nth(1).check();
  const startYear = page.getByRole("textbox", { name: "開始年", exact: true });
  await startYear.click();
  await startYear.fill("2012");
  await page.getByRole("option", { name: "2012年" }).click();
  const endYear = page.getByRole("textbox", { name: "終了年", exact: true });
  await endYear.click();
  await endYear.fill("2019");
  await page.getByRole("option", { name: "2019年" }).click();
  const endMonth = page.getByRole("textbox", { name: "終了月", exact: true });
  await endMonth.click();
  await endMonth.fill("6");
  await page.getByRole("option", { name: "6月" }).click();
  await page.getByRole("button", { name: "質問に戻る" }).click();
  await openCompanyDetails(page);
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page.getByText("加入年数が短いため、62歳から75歳です。")).toBeVisible();
  const age = page.getByRole("textbox", { name: "受取年齢" });
  await age.click();
  await expect(page.getByRole("option", { name: "61歳" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(
    page.getByRole("heading", { name: "iDeCo か企業型 DC の一時金について教えてください" }),
  ).toBeVisible();
  await expect(page.getByText("受取年齢は62〜75の範囲で入れてください")).toBeVisible();
});

test("DC age floor follows unrounded membership months", async ({ page }) => {
  await startFromInputs(page);
  await page.getByRole("checkbox", { name: "勤続期間を年月で入れる" }).nth(1).check();
  const startYear = page.getByRole("textbox", { name: "開始年", exact: true });
  await startYear.click();
  await startYear.fill("2012");
  await page.getByRole("option", { name: "2012年" }).click();
  const endYear = page.getByRole("textbox", { name: "終了年", exact: true });
  await endYear.click();
  await endYear.fill("2019");
  await page.getByRole("option", { name: "2019年" }).click();
  const endMonth = page.getByRole("textbox", { name: "終了月", exact: true });
  await endMonth.click();
  await endMonth.fill("6");
  await page.getByRole("option", { name: "6月" }).click();
  await expect(page.getByText("加入年数が短いため、62歳から75歳です。")).toBeVisible();
  const age = page.getByRole("textbox", { name: "受取年齢" }).nth(1);
  await age.click();
  await expect(page.getByRole("option", { name: "62歳" })).toBeVisible();
  await expect(page.getByRole("option", { name: "61歳" })).toHaveCount(0);
});

test("simultaneous tenure failure stays on that step", async ({ page }) => {
  await page.goto("/");
  await openCompanyDetails(page);
  const service = page.getByRole("textbox", { name: "勤続年数" });
  await service.click();
  await service.fill("61");
  await page.getByRole("option", { name: "61年" }).click();
  const age = page.getByRole("textbox", { name: "受取年齢" });
  await age.click();
  await age.fill("75");
  await page.getByRole("option", { name: "75歳" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "同時受取" }).click();
  await page.getByRole("button", { name: "結果を見る" }).click();
  await expect(page.getByRole("heading", { name: "受け取る順の比較を見ますか" })).toBeVisible();
  await expect(page.getByText("勤続の開始が生年月より前になります")).toBeVisible();
});

test("consult opens from the result and the fab, then shows the unset message", async ({ page }) => {
  await startFromInputs(page);
  const dialog = page.getByRole("dialog", { name: "AIに相談" });
  await page.locator(".consult-open").click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("画面に出ている数字の説明です。税務助言ではありません。")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.locator(".consult-fab").click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("相談内容").fill("この合計税額は何を見ればよいですか");
  await dialog.getByRole("button", { name: "送る" }).click();
  await expect(dialog.getByText("相談の準備ができていません")).toBeVisible();
});

test("birth year picker still reaches a mid-30s birth year", async ({ page }) => {
  await page.goto("/");
  const picker = page.getByRole("textbox", { name: "生年" });
  await picker.click();
  await picker.fill("1991");
  await expect(page.getByRole("option", { name: "1991年" })).toBeVisible();
});

test("no company retirement skips amounts and stays off the result", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page.getByRole("heading", { name: "会社の退職金はありますか" })).toBeVisible();
  await page.getByRole("button", { name: "ない" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  await expect(page.getByRole("heading", { name: "会社の退職金について教えてください" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "iDeCo か企業型 DC の一時金はありますか" })).toBeVisible();
  await expect(page.getByLabel("見込み受取額（円）")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "受取年齢" })).toHaveCount(0);
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "次へ" }).click();
  await page.getByRole("button", { name: "結果を見る" }).click();
  await expect(page.getByRole("textbox", { name: "手当 1" })).toHaveValue("iDeCo・企業型DC一時金");
  await expect(page.getByRole("textbox", { name: "手当 2" })).toHaveCount(0);
  const results = page.locator("#results");
  await expect(results.getByText("会社退職金")).toHaveCount(0);
  await expect(results.getByText("iDeCo・企業型DC一時金").first()).toBeVisible();
  await expect(results.getByRole("heading", { name: "同時 / 退職金先 / iDeCo先" })).toHaveCount(0);
});

test("third allowance omits iDeCo and ages under 60", async ({ page }) => {
  await startFromInputs(page);
  await page.getByRole("button", { name: "手当を追加する（最大6件）" }).click();
  const kind = page.getByRole("textbox", { name: "手当 3" });
  await kind.scrollIntoViewIfNeeded();
  await kind.click();
  await expect(page.getByRole("option", { name: "iDeCo・企業型DC一時金" })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "会社退職金" })).toBeVisible();
  await expect(page.getByRole("option", { name: "小規模企業共済" })).toBeVisible();
  await expect(page.getByRole("option", { name: "その他" })).toBeVisible();
  await page.keyboard.press("Escape");
  const age = page.getByRole("textbox", { name: "受取年齢" }).nth(2);
  await expect(age).toHaveValue("60歳");
  await age.click();
  await expect(page.getByRole("option").first()).toHaveText("60歳");
  await expect(page.getByRole("option", { name: "3歳", exact: true })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "40歳", exact: true })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "59歳", exact: true })).toHaveCount(0);
  await age.fill("3");
  await expect(page.getByText("3歳の誕生日")).toHaveCount(0);
  await expect(page.getByRole("option", { name: "3歳", exact: true })).toHaveCount(0);
});

test("partial year digits open the 2000s, not 1920", async ({ page }) => {
  await page.goto("/");
  const picker = page.getByRole("textbox", { name: "生年" });
  await picker.click();
  await picker.fill("20");
  await expect(page.getByRole("option", { name: "2000年" })).toBeVisible();
  await expect(page.getByRole("option", { name: "1920年" })).toHaveCount(0);
});

test("adding an empty allowance or months after the receipt year does not lower the tax", async ({ page }) => {
  await startFromInputs(page);
  const total = page.locator(".ledger-cell", { hasText: "現在の入力" }).locator(".figure");
  await page.getByRole("button", { name: "手当 2 を削除" }).click();
  await page.getByRole("textbox", { name: "勤続年数" }).click();
  await page.getByRole("textbox", { name: "勤続年数" }).fill("10");
  await page.getByRole("option", { name: "10年", exact: true }).click();
  await expect(total).toHaveText("2,029,284円");
  await page.getByRole("button", { name: "手当を追加する（最大6件）" }).click();
  await expect(page.getByRole("button", { name: "手当 2 を削除" })).toBeVisible();
  await expect(total).toHaveText("2,029,284円");
  await page.getByRole("button", { name: "手当 2 を削除" }).click();
  await page.getByRole("checkbox", { name: "勤続期間を年月で入れる" }).check();
  await page.getByRole("textbox", { name: "終了年" }).click();
  await page.getByRole("textbox", { name: "終了年" }).fill("2045");
  await page.getByRole("option", { name: "2045年" }).click();
  await expect(page.getByText("受取年（2025年）より後は控除に入れていません")).toBeVisible();
  await expect(total).toHaveText("2,029,284円");
});

test("switching to months keeps the tax when contributions end before the receipt", async ({ page }) => {
  await startFromInputs(page);
  const age = page.getByRole("textbox", { name: "受取年齢" }).nth(1);
  await age.click();
  await age.fill("65");
  await page.getByRole("option", { name: "65歳" }).click();
  const end = page.getByRole("textbox", { name: "拠出終了年齢（任意）" });
  await end.click();
  await end.fill("60");
  await page.getByRole("option", { name: "60歳" }).click();
  const total = page.locator(".ledger-cell", { hasText: "現在の入力" }).locator(".figure");
  await expect(total).toHaveText("1,368,544円");
  await page.getByRole("checkbox", { name: "勤続期間を年月で入れる" }).nth(1).check();
  await expect(page.getByRole("textbox", { name: "終了年", exact: true })).toHaveValue("2025年");
  await expect(total).toHaveText("1,368,544円");
});

test("the receipt age counts only the contributions made by that year", async ({ page }) => {
  await startFromInputs(page);
  await page.getByRole("checkbox", { name: "勤続期間を年月で入れる" }).nth(1).check();
  const start = page.getByRole("textbox", { name: "開始年", exact: true });
  await start.click();
  await start.fill("2020");
  await page.getByRole("option", { name: "2020年" }).click();
  const end = page.getByRole("textbox", { name: "終了年", exact: true });
  await end.click();
  await end.fill("2035");
  await page.getByRole("option", { name: "2035年" }).click();
  await expect(page.getByText("受取年齢は62〜75の範囲で入れてください")).toBeVisible();
  const age = page.getByRole("textbox", { name: "受取年齢" }).nth(1);
  await age.click();
  await age.fill("62");
  await page.getByRole("option", { name: "62歳" }).click();
  await expect(page.getByText("受取年齢は62〜75の範囲で入れてください")).toBeHidden();
});
