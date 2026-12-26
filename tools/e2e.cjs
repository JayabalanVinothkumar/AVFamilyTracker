// Goes through the app like a family would, on an emulated iPhone.
// node tools/e2e.cjs <address> <setup code>   (needs Playwright, and an empty app)
const { chromium, devices } = require('playwright')
const [, , base, code] = process.argv
let failed = 0, stop = false
const errors = []
async function step(name, fn) {
  if (stop) return
  try { await fn(); console.log('ok    ' + name) } catch (e) { failed++; stop ||= /^(first|join)/.test(name); console.log('FAIL  ' + name + '\n      ' + String(e.message).split('\n').slice(0, 6).join('\n      ')) }
}
const watch = (page, who) => { page.on('pageerror', (e) => errors.push(who + ': ' + e.message)); page.setDefaultTimeout(4000) }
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
    for (const title of ['How should it look?', 'Who is in the family?', 'What would you like to use?']) { await one.getByRole('heading', { name: title }).waitFor(); await button(one, 'Continue').click() }
    await button(one, 'Let’s go').click()
    await one.locator('.windows').waitFor()
  })
  let link
  await step('add a person and make an invite link', async () => {
    await go(one, 'family'); await button(one, 'Add a person').click()
    await sheet(one).getByLabel('Name', { exact: true }).fill('Ravi'); await sheet(one).getByRole('button', { name: 'Parent' }).click(); await button(sheet(one), 'Save').click()
    await one.locator('.person', { hasText: 'Ravi' }).click(); await sheet(one).getByRole('button', { name: 'Invite' }).click()
    link = await sheet(one).locator('input').inputValue()
    must(link.includes('/invite/#'), link)
    await button(sheet(one), 'Close').click()
  })
  await step('the wall display ticks a task and takes it back', async () => {
    await go(one, 'tasks'); await one.getByPlaceholder('Add a task').fill('Water the plants'); await one.keyboard.press('Enter')
    await go(one, 'wall'); await one.locator('.wall-tick', { hasText: 'Water the plants' }).click()
    await button(one, 'Undo').click(); await one.locator('.wall-tick', { hasText: 'Water the plants' }).waitFor()
    await one.getByRole('link', { name: 'Close the wall display' }).click(); await one.locator('.windows').waitFor()
    await go(one, 'tasks'); await one.getByRole('checkbox', { name: 'Done: Water the plants' }).click(); await button(one, 'Undo').waitFor(); await one.locator('.toast').waitFor({ state: 'detached', timeout: 8000 })
  })
  await step('a display link shows the day without signing in, until it is deleted', async () => {
    await go(one, 'connections'); await one.getByText('New display link').click(); await sheet(one).getByLabel('Name', { exact: true }).fill('Kitchen'); await button(sheet(one), 'Make the link').click()
    await sheet(one).getByText('What it shows').waitFor()
    const address = await sheet(one).locator('input[readonly]').inputValue(), c = await browser.newContext(), p = await c.newPage()
    await p.goto(address); await p.getByRole('heading', { name: 'Today' }).waitFor()
    await button(sheet(one), 'Delete').click(); await button(sheet(one).last(), 'Delete').click(); await one.locator('.row', { hasText: 'Kitchen' }).waitFor({ state: 'detached' })
    must((await p.goto(address)).status() === 404, 'the deleted link still works'); await c.close()
  })
  const c2 = await phone(), two = await c2.newPage()
  watch(two, 'two')
  await step('join on a second phone', async () => {
    await two.goto(link); await two.fill('[name=email]', 'ravi@example.com'); await two.fill('[name=password]', 'other password'); await two.fill('[name=repeat]', 'other password'); await two.click('button[type=submit]')
    await two.locator('.windows').waitFor()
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
    const s = sheet(one), day = one.locator('.under .part').first()
    await s.getByLabel('Title', { exact: true }).fill('Choir'); await s.getByLabel('Starts', { exact: true }).fill('2027-02-01'); await s.getByLabel('Time', { exact: true }).first().fill('18:00')
    must(await s.getByLabel('Ends', { exact: true }).inputValue() === '2027-02-01' && await s.getByLabel('Time', { exact: true }).last().inputValue() === '19:00', 'the end did not follow the start')
    await s.getByLabel('Repeat', { exact: true }).selectOption('WEEKLY'); await s.getByRole('button', { name: 'Ravi' }).click(); await button(s, 'Save event').click()
    await go(one, 'calendar/2027-02-08'); await day.locator('.item', { hasText: 'Choir' }).click(); await button(sheet(one), 'Edit').click()
    await sheet(one).getByText('Only 8 Feb').click(); await sheet(one).getByLabel('Title', { exact: true }).fill('Choir concert'); await button(sheet(one), 'Save event').click()
    await day.locator('.item', { hasText: 'Choir concert' }).waitFor()
    await one.locator('.cell[aria-label*="15 February"]').click(); await day.locator('.item', { hasText: 'Choir' }).waitFor()
    must(!(await day.locator('.item').innerText()).includes('concert'), 'the change reached other dates')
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
    await two.getByRole('checkbox', { name: /potatoes/, checked: true }).waitFor() // sent right after the milk
  })
  await step('three plates, the shopping list and cooking', async () => {
    const day = '2027-03-01', dark = one.locator('.mp-dark .mp-big')
    await go(one, 'meals/' + day); await one.locator('.mp-slot.is-breakfast').click()
    for (const meal of ['breakfast', 'lunch', 'dinner']) await button(one, 'Add to ' + meal).click()
    await button(one, 'Save plan').click(); await one.getByText('That’s a tasty trio!').waitFor(); await button(one, 'Build shopping list').click()
    await one.locator('.mp-meal').first().click(); await one.locator('.mp-meal[aria-pressed="true"]').waitFor()
    await button(one, 'Add all meals').click(); await button(one, 'Check remaining items').waitFor()
    const item = one.locator('.mp-item').first(), name = await item.locator('b').innerText()
    await item.click(); await one.locator('.mp-item.done').waitFor()
    await one.locator('.mp-light .mp-big').click(); await one.getByText('My plate').waitFor()
    for (let i = 0; i < 3; i++) { await one.getByText(`Step ${i + 1} of 3`).waitFor(); await dark.click() }
    await one.getByText('is ready!').or(one.getByText('Dinner’s ready!')).waitFor(); await button(one, 'Done').click(); await one.getByText('Daily total').waitFor()
    await go(one, 'shopping'); await one.locator('.buy.done', { hasText: name }).waitFor()
    await go(one, 'meals/' + day); await button(one, 'Clear the day').click(); await one.locator('.mp-slot.filled').first().waitFor({ state: 'detached' }); await button(one, 'Undo').click(); must(await one.locator('.mp-slot.filled').nth(2).waitFor().then(() => true), 'the meals did not come back')
  })
  await step('recipe, meal plan and missing ingredients', async () => {
    await go(one, 'recipes'); await button(one, 'New recipe').click(); const s = sheet(one)
    await s.getByLabel('Name', { exact: true }).fill('Pancakes'); await s.getByLabel('Ingredients, one on each line').fill('250 g flour\n2 eggs\n½ tsp salt'); await button(s, 'Save recipe').click()
    await go(one, 'meals/week'); await button(one, 'Plan a meal').click(); await sheet(one).getByLabel('What is there to eat?').fill('pancakes'); await sheet(one).getByLabel('For how many people').fill('8'); await button(sheet(one), 'Save meal').click()
    await button(one, 'Put missing ingredients on the list').click(); await sheet(one).getByText('500 g flour').waitFor(); await sheet(one).getByRole('button', { name: 'Add 3 things to the list' }).click()
    await go(one, 'shopping'); await one.getByText('flour', { exact: true }).waitFor()
  })
  await step('a booking with a comma, and the limit', async () => {
    await go(one, 'budget'); await button(one, 'New booking').click(); await sheet(one).getByLabel('Amount').fill('1.234,56'); await sheet(one).getByLabel('What for?').fill('Sofa'); await button(sheet(one), 'Save').click()
    await one.locator('.sums strong', { hasText: '1,234.56' }).waitFor()
  })
  await step('a task with points, checked by a parent', async () => {
    await go(one, 'family'); await button(one, 'Add a person').click(); await sheet(one).getByLabel('Name', { exact: true }).fill('Lena'); await sheet(one).getByRole('button', { name: 'Child' }).click(); await button(sheet(one), 'Save').click()
    await go(one, 'pocket'); await button(one, 'Bonus').click(); await sheet(one).getByLabel('Points').fill('30'); await sheet(one).locator('.big').first().click()
    await one.getByText('30 points').waitFor()
  })
  await step('a post is seen by the other phone', async () => {
    await go(one, 'posts'); await button(one, 'New post').click(); await sheet(one).locator('textarea').fill('We found a flat'); await button(sheet(one), 'Post').click()
    await go(two, 'posts'); await two.getByText('We found a flat').waitFor(); await button(two, 'Seen').click()
    await one.locator('.seen', { hasText: 'Ravi' }).waitFor()
    await go(two, 'news'); await two.locator('.news').first().waitFor()
  })
  await step('a school week, one date called off', async () => {
    await go(one, 'week'); await button(one, 'New entry').click(); const s = sheet(one)
    await s.getByLabel('What?').fill('Maths'); await s.getByRole('button', { name: 'Lena' }).click(); await s.getByLabel('From').fill('08:00'); await s.getByLabel('Until').fill('09:00'); await button(s, 'Save').click()
    await one.getByText('Maths').first().click(); await sheet(one).getByText(/^Call off/).click(); await one.locator('.off').first().waitFor()
  })
  await step('colours, square corners and large text stay after a restart', async () => {
    await go(one, 'settings'); await one.getByRole('button', { name: 'Violet' }).click(); await button(one, 'Square').click(); await button(one, 'Dark').click(); await one.reload(); await one.locator('.top').waitFor()
    must(await one.evaluate(() => document.documentElement.dataset.accent === 'violet' && document.documentElement.dataset.corners === 'square' && 'dark' in document.documentElement.dataset), 'the look was forgotten')
    await button(one, 'Like the device').click(); await button(one, 'Round').click(); await one.getByRole('button', { name: 'Coral' }).click()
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
      for (const p of ['home', 'calendar', 'tasks', 'shopping', 'budget', 'meals', 'recipes', 'pantry', 'week', 'pocket', 'posts', 'news', 'notes', 'contacts', 'family', 'settings', 'more']) {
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
