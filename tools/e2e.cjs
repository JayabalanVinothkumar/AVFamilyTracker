// Goes through the app like a family would, on an emulated iPhone.
// node tools/e2e.cjs <address> <setup code>   (needs Playwright, and an empty app)
const { chromium, devices } = require('playwright')
const [, , base, code] = process.argv
let failed = 0
const errors = []
async function step(name, fn) {
  try { await fn(); console.log('ok    ' + name) } catch (e) { failed++; console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n').slice(0, 6).join('\n      ')) }
}
const watch = (page, who) => { page.on('pageerror', (e) => errors.push(who + ': ' + e.message)); page.setDefaultTimeout(6000) }
const must = (v, text) => { if (!v) throw new Error(text) }

;(async () => {
  const browser = await chromium.launch()
  const phone = () => browser.newContext({ ...devices['iPhone 15'], timezoneId: 'Europe/Berlin', permissions: ['notifications', 'clipboard-read', 'clipboard-write'] })
  const c1 = await phone(), one = await c1.newPage()
  watch(one, 'one')
  const go = (p, hash) => p.evaluate((x) => { location.hash = '#/' + x }, hash)
  const button = (p, name) => p.getByRole('button', { name, exact: true })
  const sheet = (p) => p.locator('dialog[open]')

  await step('first start with the setup code', async () => {
    await one.goto(base)
    await one.fill('[name=code]', code); await one.fill('[name=family]', 'Demo'); await one.fill('[name=name]', 'Maya'); await one.fill('[name=email]', 'maya@example.com'); await one.fill('[name=password]', 'demo password')
    await one.click('button[type=submit]')
    await one.getByRole('heading', { name: 'Today' }).waitFor()
  })
  let link
  await step('add a person and make an invite link', async () => {
    await go(one, 'family'); await button(one, 'Add a person').click()
    await sheet(one).getByLabel('Name').fill('Ravi'); await sheet(one).getByRole('button', { name: 'Parent' }).click(); await button(sheet(one), 'Save').click()
    await one.locator('.person', { hasText: 'Ravi' }).click(); await sheet(one).getByRole('button', { name: 'Invite' }).click()
    link = await sheet(one).locator('input').inputValue()
    must(link.includes('/invite/#'), link)
    await button(sheet(one), 'Close').click()
  })
  const c2 = await phone(), two = await c2.newPage()
  watch(two, 'two')
  await step('join on a second phone', async () => {
    await two.goto(link); await two.fill('[name=email]', 'ravi@example.com'); await two.fill('[name=password]', 'other password'); await two.click('button[type=submit]')
    await two.getByRole('heading', { name: 'Today' }).waitFor()
  })
  await step('a task shows on the second phone within seconds', async () => {
    await go(two, 'tasks'); await two.getByPlaceholder('Add a task').waitFor()
    await go(one, 'tasks'); await one.getByPlaceholder('Add a task').fill('Feed the cat'); await one.keyboard.press('Enter')
    await two.getByText('Feed the cat').waitFor({ timeout: 4000 })
    await two.getByRole('checkbox').first().click()
    await one.getByText('Feed the cat').first().waitFor({ state: 'detached', timeout: 8000 }).catch(async () => { must(await one.locator('.task').count() === 0, 'still open on the first phone') })
  })
  await step('a weekly event, then one date moved', async () => {
    await go(one, 'calendar'); await button(one, 'New event').click()
    const s = sheet(one)
    await s.getByLabel('Title').fill('Choir'); await s.getByLabel('Starts').fill('2027-02-01'); await s.getByLabel('Time').first().fill('18:00')
    must(await s.getByLabel('Ends').inputValue() === '2027-02-01' && await s.getByLabel('Time').last().inputValue() === '19:00', 'the end did not follow the start')
    await s.getByLabel('Repeat', { exact: true }).selectOption('WEEKLY'); await s.getByRole('button', { name: 'Ravi' }).click(); await button(s, 'Save').click()
    await go(one, 'calendar/2027-02-08'); await one.locator('.item', { hasText: 'Choir' }).click(); await button(sheet(one), 'Edit').click()
    await sheet(one).getByText('Only 8 Feb').click(); await sheet(one).getByLabel('Title').fill('Choir concert'); await button(sheet(one), 'Save').click()
    await one.locator('.item', { hasText: 'Choir concert' }).waitFor()
    await one.locator('.cell[aria-label*="15 February"]').click(); await one.locator('.item', { hasText: 'Choir' }).waitFor()
    must(!(await one.locator('.item').innerText()).includes('concert'), 'the change reached other dates')
  })
  await step('shopping without a connection', async () => {
    await go(one, 'shopping'); const add = one.getByPlaceholder('Add, for example 2 kg potatoes')
    await add.fill('2 kg potatoes'); await one.keyboard.press('Enter'); await one.getByText('Fruit and vegetables').waitFor()
    await one.waitForTimeout(400); await c1.setOffline(true)
    await add.fill('Milk'); await one.keyboard.press('Enter'); await one.getByRole('checkbox', { name: /potatoes/ }).click()
    await one.getByText('Milk, eggs, cheese').waitFor()
    await one.getByText(/waiting on this phone/).waitFor()
    await one.reload(); await one.getByText('Milk, eggs, cheese').waitFor({ timeout: 9000 })
    await c1.setOffline(false); await one.evaluate(() => dispatchEvent(new Event('online')))
    await go(two, 'shopping'); await two.getByText('Milk, eggs, cheese').waitFor({ timeout: 20000 })
    must(await two.getByRole('checkbox', { name: /potatoes/ }).getAttribute('aria-checked') === 'true', 'the tick did not arrive')
  })
  await step('recipe, meal plan and missing ingredients', async () => {
    await go(one, 'recipes'); await button(one, 'New recipe').click(); const s = sheet(one)
    await s.getByLabel('Name').fill('Pancakes'); await s.getByLabel('Ingredients, one on each line').fill('250 g flour\n2 eggs\n½ tsp salt'); await button(s, 'Save').click()
    await go(one, 'meals'); await button(one, 'Plan a meal').click(); await sheet(one).getByLabel('What is there to eat?').fill('pancakes'); await sheet(one).getByLabel('For how many people').fill('8'); await button(sheet(one), 'Save').click()
    await button(one, 'Put missing ingredients on the list').click(); await sheet(one).getByText('500 g flour').waitFor(); await sheet(one).getByRole('button', { name: 'Add 3 things to the list' }).click()
    await go(one, 'shopping'); await one.getByText('flour', { exact: true }).waitFor()
  })
  await step('a booking with a comma, and the limit', async () => {
    await go(one, 'budget'); await button(one, 'New booking').click(); await sheet(one).getByLabel('Amount').fill('1.234,56'); await sheet(one).getByLabel('What for?').fill('Sofa'); await button(sheet(one), 'Save').click()
    await one.locator('.sums strong', { hasText: '1,234.56' }).waitFor()
  })
  await step('the calendar on its own', async () => {
    const solo = await c1.newPage(); watch(solo, 'calendar'); await solo.goto(base + '/calendar')
    await solo.locator('.month').waitFor()
    must(await solo.title() === 'Our Calendar' && await solo.locator('.tabs').count() === 0, 'not the calendar app')
    must((await solo.locator('link[rel=manifest]').getAttribute('href')) === '/calendar.webmanifest', 'manifest')
    await solo.close()
  })
  await step('every page opens in light and dark, without sideways scrolling', async () => {
    for (const scheme of ['light', 'dark']) {
      await one.emulateMedia({ colorScheme: scheme })
      for (const p of ['home', 'calendar', 'tasks', 'shopping', 'budget', 'meals', 'recipes', 'pantry', 'week', 'notes', 'contacts', 'family', 'settings', 'more']) {
        await go(one, p); await one.waitForTimeout(250)
        must(await one.evaluate(() => document.documentElement.scrollWidth <= innerWidth), p + ' is wider than the screen')
      }
    }
  })
  await step('sign out clears the phone', async () => {
    await go(one, 'settings'); await one.getByRole('button', { name: 'Sign out', exact: true }).click(); await one.getByRole('button', { name: 'Sign in' }).waitFor()
    must(!(await one.evaluate(async () => (await (await caches.open('data')).keys()).length > 0)), 'data stayed on the phone')
  })
  await browser.close()
  if (errors.length) { failed++; console.log('Errors on the pages:\n' + errors.join('\n')) }
  process.exit(failed ? 1 : 0)
})()
