import { test, expect } from '@playwright/test'

const SCREENSHOTS = 'tests/e2e/screenshots'

// ---------------------------------------------------------------------------
// Ensure the session is in the expected state before each test.
// The server is already running at localhost:7700 with one live session.
//
// NOTE: We cannot use waitForLoadState('networkidle') because the SSE
// connection (EventSource to /api/events) keeps an open HTTP connection
// indefinitely. Instead we wait for the session card to appear in the DOM.
// ---------------------------------------------------------------------------

test.beforeEach(async ({ page }) => {
  // Reset session status to needs_input (it may have been changed by a prior test)
  await page.request.post('/api/status', {
    data: { session: 'claude-94011', status: 'needs_input' },
  })

  await page.goto('/')

  // Wait for the session card to render (proves both fetch + React render finished)
  await page.locator('text=agent-watchtower/main').first().waitFor({ state: 'visible', timeout: 10_000 })
})

// ---------------------------------------------------------------------------
// 1. Dashboard loads and title is "Agent Watchtower"
// ---------------------------------------------------------------------------

test('dashboard loads and title is Agent Watchtower', async ({ page }) => {
  // Title may have a notification count prefix like "(1) " when needs_input
  await expect(page).toHaveTitle(/Agent Watchtower/)
  await page.screenshot({ path: `${SCREENSHOTS}/01-dashboard-loaded.png`, fullPage: true })
})

// ---------------------------------------------------------------------------
// 2. Connection badge shows "LIVE"
// ---------------------------------------------------------------------------

test('connection badge shows LIVE', async ({ page }) => {
  // The LIVE badge text is "Live" with CSS text-transform: uppercase
  const liveBadge = page.locator('text=Live').first()
  await expect(liveBadge).toBeVisible()
  await expect(liveBadge).toHaveCSS('text-transform', 'uppercase')

  await page.screenshot({ path: `${SCREENSHOTS}/02-live-badge.png`, fullPage: true })
})

// ---------------------------------------------------------------------------
// 3. StatsBar shows session count
// ---------------------------------------------------------------------------

test('StatsBar shows session count', async ({ page }) => {
  // The stats bar displays the number "1" followed by "sessions"
  const sessionsLabel = page.locator('text=sessions').first()
  await expect(sessionsLabel).toBeVisible()

  // The parent container should contain the count "1"
  const statsBar = sessionsLabel.locator('..')
  await expect(statsBar).toContainText('1')

  await page.screenshot({ path: `${SCREENSHOTS}/03-stats-bar.png`, fullPage: true })
})

// ---------------------------------------------------------------------------
// 4. Session card for agent-watchtower/main is visible
// ---------------------------------------------------------------------------

test('session card for agent-watchtower/main is visible', async ({ page }) => {
  const cardTitle = page.locator('text=agent-watchtower/main').first()
  await expect(cardTitle).toBeVisible()

  await page.screenshot({ path: `${SCREENSHOTS}/04-session-card.png`, fullPage: true })
})

// ---------------------------------------------------------------------------
// 5. Status badge shows "NEEDS INPUT"
// ---------------------------------------------------------------------------

test('status badge shows NEEDS INPUT', async ({ page }) => {
  // The StatusBadge renders "Needs Input" in a span with inline styles including
  // text-transform: uppercase and letter-spacing: 0.03em. The header also has
  // a notification counter "1 needs input" that matches text selectors.
  // We find all spans containing "Needs Input" and filter to the one with
  // the uppercase text-transform (the actual status badge).
  const allBadges = page.locator('span', { hasText: /Needs Input/i })
  const count = await allBadges.count()

  let statusBadge = allBadges.first()
  for (let i = 0; i < count; i++) {
    const el = allBadges.nth(i)
    const transform = await el.evaluate(
      (node) => window.getComputedStyle(node).textTransform
    )
    if (transform === 'uppercase') {
      statusBadge = el
      break
    }
  }

  await expect(statusBadge).toBeVisible()
  await expect(statusBadge).toHaveCSS('text-transform', 'uppercase')

  await page.screenshot({ path: `${SCREENSHOTS}/05-needs-input-badge.png`, fullPage: true })
})

// ---------------------------------------------------------------------------
// 6. Filter tabs are visible (All, Needs Attention, Claude, Codex, Gemini)
// ---------------------------------------------------------------------------

test('filter tabs are visible', async ({ page }) => {
  const expectedTabs = ['All', 'Needs Attention', 'Claude', 'Codex', 'Gemini']

  for (const tabText of expectedTabs) {
    const tab = page.getByRole('button', { name: tabText })
    await expect(tab).toBeVisible()
  }

  await page.screenshot({ path: `${SCREENSHOTS}/06-filter-tabs.png`, fullPage: true })
})

// ---------------------------------------------------------------------------
// 7. Clicking a card expands it and shows "Focus in Terminal" button
// ---------------------------------------------------------------------------

test('clicking a card expands it and shows Focus in Terminal button', async ({ page }) => {
  // The "Focus in Terminal" button should NOT be visible before clicking
  const focusButton = page.getByRole('button', { name: /Focus in Terminal/ })
  await expect(focusButton).toBeHidden()

  // Click the session card to expand it
  const card = page.locator('text=agent-watchtower/main').first()
  await card.click()

  // Now the "Focus in Terminal" button should be visible
  await expect(focusButton).toBeVisible()

  await page.screenshot({ path: `${SCREENSHOTS}/07-card-expanded.png`, fullPage: true })
})

// ---------------------------------------------------------------------------
// 8. Clicking again collapses the card
// ---------------------------------------------------------------------------

test('clicking expanded card again collapses it', async ({ page }) => {
  const focusButton = page.getByRole('button', { name: /Focus in Terminal/ })

  // First click: expand
  const card = page.locator('text=agent-watchtower/main').first()
  await card.click()
  await expect(focusButton).toBeVisible()

  await page.screenshot({ path: `${SCREENSHOTS}/08a-card-expanded-before-collapse.png`, fullPage: true })

  // Second click: collapse
  await card.click()
  await expect(focusButton).toBeHidden()

  await page.screenshot({ path: `${SCREENSHOTS}/08b-card-collapsed.png`, fullPage: true })
})
