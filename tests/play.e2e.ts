import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { createHash } from 'node:crypto';
import { openPublicLink, publicGameUrl, publicInvite } from './invite-links';

const square = (page: Page, index: number) => page.getByRole('button', { name: new RegExp('^Square ' + (index + 1) + ',') });
const name = (page: Page, slot: 'one' | 'two') => page.locator('#name-' + slot);
const mode = (page: Page, value: 'ai' | 'local' | 'online') => page.locator('[data-mode="' + value + '"]');

async function expectPlayReady(page: Page) {
  await expect(page.locator('#install-button')).toBeVisible();
  await expect(page.locator('#install-dialog')).toBeHidden();
}

const dismissInstall = (page: Page) => page.getByRole('button', { name: 'Not now' }).click();

async function visit(page: Page) {
  await page.goto('./');
  await expectPlayReady(page);
}

async function startLocal(page: Page, firstPlayer = 'Emu') {
  await visit(page);
  await mode(page, 'local').click();
  await name(page, 'one').fill(firstPlayer);
  await name(page, 'two').fill('Nova');
  await page.locator('#profile-one').getByRole('radio', { name: 'gold' }).check({ force: true });
  await page.getByRole('button', { name: 'Start battle' }).click();
}

test('the board highlights mouse hover and keyboard focus but stays quiet under a finger', async ({ page, isMobile }) => {
  await startLocal(page);
  const center = square(page, 4);
  const idleBorder = await square(page, 8).evaluate(cell => getComputedStyle(cell).borderColor);
  if (isMobile) {
    const touch = await page.context().newCDPSession(page);
    const bounds = (await center.boundingBox())!;
    const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2, force: 0.1 };
    // Start with a real mouse hover to cover switching input on a hybrid device.
    await page.mouse.move(point.x, point.y);
    await expect(center).not.toHaveCSS('border-color', idleBorder);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await expect(center).toHaveCSS('border-color', idleBorder);
    await expect(center).toHaveCSS('background-image', await square(page, 8).evaluate(cell => getComputedStyle(cell).backgroundImage));
    await expect(center).toHaveAttribute('data-mark', '');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(center).toHaveAttribute('data-mark', '');
    await center.tap();
    await expect(center).toHaveAttribute('data-mark', 'X');
    await touch.detach();
  } else {
    await center.hover();
    await expect(center).not.toHaveCSS('border-color', idleBorder);
  }
  await center.focus();
  await page.keyboard.press('ArrowRight');
  await expect(square(page, 5)).toBeFocused();
  await expect(square(page, 5)).toHaveCSS('outline-style', 'solid');
});

test('game settings card and browser Back across mode creation and play', async ({ page }) => {
  await page.goto('./icon.svg');
  const previous = page.url();
  await visit(page);
  const card = page.getByRole('region', { name: 'Game settings' });
  const variant = card.getByRole('combobox', { name: 'Game mode' });
  for (const type of ['ai', 'local', 'online'] as const) {
    await mode(page, type).click();
    await expect(variant.locator('option')).toHaveText(['Standard', 'Vanish']);
    if (type === 'online') {
      await page.getByText('Join a friend', { exact: true }).click();
      await expect(card).toBeHidden();
      await page.getByText('Public match', { exact: true }).click();
      await expect(card).toBeVisible();
    }
    await page.goBack();
    await expect(page.locator('#home-title')).toBeFocused();
    await page.goForward();
    await expect(variant).toBeVisible();
    if (type === 'local') {
      await page.locator('#start-button').click();
      await square(page, 4).click();
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await page.goBack();
      await expect(page.locator('#settings-dialog')).toBeHidden();
      await expect(square(page, 4)).toHaveAttribute('data-mark', 'X');
      await page.goBack();
      await expect(mode(page, type)).toBeVisible();
      await mode(page, type).click();
      await page.getByRole('button', { name: 'Resume match' }).click();
      await expect(square(page, 4)).toHaveAttribute('data-mark', 'X');
    }
    await page.getByRole('button', { name: 'All modes' }).click();
    await expect(mode(page, type)).toBeVisible();
  }
  await page.goBack();
  await expect(page).toHaveURL(previous);
});

test('Back from a room invitation opens modes and Forward restores the guest code', async ({ page }) => {
  for (const [link, code] of [['./#room=ABC23', 'ABC23'], ['./?room=DEF45', 'DEF45'], ['./#room=', '']]) {
    await page.goto(link);
    await expectPlayReady(page);
    const destination = page.url();
    await expect(page.locator('#join-code')).toHaveValue(code);
    await page.goBack();
    await expect(page.locator('#home')).toBeVisible();
    expect(page.url()).not.toContain('room=');
    await page.goForward();
    await expect(page).toHaveURL(destination);
    await expect(page.locator('#join-code')).toHaveValue(code);
    await expect(page.locator('#install-dialog')).toBeHidden();
    if (!code) await expect(page.locator('#join-error')).toContainText('five-character');
    await page.getByRole('button', { name: 'All modes' }).click();
    await expect(page.locator('#home')).toBeVisible();
  }
});

test('local win, winning line, celebration, rematch, and saved score', async ({ page }) => {
  const exceptions: string[] = [];
  page.on('pageerror', error => exceptions.push(error.message));
  await startLocal(page);
  await expect(page.locator('#turn-status')).toHaveText('Emu’s turn · X');
  for (const i of [0, 2, 4, 3, 8]) await square(page, i).click();
  const result = page.getByRole('dialog', { name: 'Emu wins!' });
  await expect(result).toBeVisible();
  await expect(result.locator('#result-trophy')).toBeVisible();
  await expect(page.locator('.cell.winning')).toHaveCount(3);
  await expect(page.locator('#strike')).toBeVisible();
  await expect.poll(() => result.locator('canvas').evaluate(canvas => (canvas as HTMLCanvasElement).width)).toBeGreaterThan(300);
  await expect(result.getByRole('button', { name: 'Rematch' })).toBeFocused();
  await result.getByRole('button', { name: 'Rematch' }).click();
  await expect(page.locator('#turn-status')).toHaveText('Nova’s turn · X');
  await expect(page.locator('#round-counter')).toHaveText('Round 2');
  await expect(page.locator('#score dd')).toHaveText(['1', '0', '0']);
  await square(page, 4).click();
  await page.reload();
  await expectPlayReady(page);
  await mode(page, 'local').click();
  await page.getByRole('button', { name: 'Resume match' }).click();
  await expect(square(page, 4)).toHaveAttribute('aria-label', 'Square 5, X, last move');
  await expect(page.locator('#score dd')).toHaveText(['1', '0', '0']);
  expect(exceptions).toEqual([]);
});

test('top bar labels adapt and both dialogs open from home, setup and play', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await visit(page);
  const bar = page.getByRole('banner');
  const help = bar.getByRole('button', { name: 'How to play' });
  const settings = bar.getByRole('button', { name: 'Settings' });
  for (const control of [settings, help]) await expect(control.locator('span')).toBeVisible();
  for (const screen of ['home', 'setup', 'game']) {
    if (screen === 'setup') {
      await page.setViewportSize({ width: 320, height: 568 });
      await mode(page, 'local').click();
      await expect(page.getByRole('combobox', { name: 'Game mode', exact: true })).toHaveValue('standard');
    }
    if (screen === 'game') {
      await page.getByRole('button', { name: 'Start battle' }).click();
      await page.setViewportSize({ width: 568, height: 320 });
    }
    for (const [control, title, close] of [[help, 'How to play', 'Got it'], [settings, 'Settings', 'Done']] as const) {
      if (screen !== 'home') await expect(control.locator('span')).toBeHidden();
      await expect(control.locator('svg')).toBeInViewport({ ratio: 1 });
      await control.click();
      const dialog = page.getByRole('dialog', { name: title, exact: true });
      await expect(dialog).toBeVisible();
      if (title === 'Settings') {
        const select = dialog.getByRole('combobox', { name: 'Default game mode' });
        await expect(select.locator('option')).toHaveText(['Standard', 'Vanish']);
        if (screen === 'game') await select.selectOption('vanish');
      }
      await dialog.getByRole('button', { name: close, exact: true }).click();
      await expect(control).toBeFocused();
    }
  }
  await expect(page.locator('#round-counter')).toHaveText('Round 1');
  await square(page, 0).click();
  await expect(square(page, 0)).toHaveAttribute('data-mark', 'X');
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const control of [settings, help]) await expect(control.locator('span')).toBeVisible();
});

test('Vanish default, per-game override, and saved local match', async ({ page }) => {
  await visit(page);
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  const preference = page.getByRole('combobox', { name: 'Default game mode' });
  const variant = page.getByRole('combobox', { name: 'Game mode', exact: true });
  await settings.click();
  await expect(preference).toHaveValue('standard');
  await preference.selectOption('vanish');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.reload();
  await expectPlayReady(page);
  await mode(page, 'local').click();
  await expect(variant.locator('option')).toHaveText(['Standard', 'Vanish']);
  await expect(variant).toHaveValue('vanish');
  await variant.selectOption('standard');
  await page.getByRole('button', { name: 'Start battle' }).click();
  await expect(page.locator('#round-counter')).toHaveText('Round 1');
  await page.getByRole('button', { name: 'All modes' }).click();
  await mode(page, 'local').click();
  await expect(variant).toHaveValue('vanish');
  await page.getByRole('button', { name: 'Start battle' }).click();
  for (const i of [0, 3, 1, 4, 6, 8]) await square(page, i).click();
  await expect(square(page, 0)).toHaveAccessibleName('Square 1, X, vanishes on this turn');
  await square(page, 2).click();
  await expect(square(page, 0)).toHaveAttribute('data-mark', '');
  await expect(square(page, 3)).toHaveClass(/expiring/);
  await page.getByRole('button', { name: 'All modes' }).click();
  await settings.click();
  await preference.selectOption('standard');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await mode(page, 'local').click();
  await expect(variant).toHaveValue('standard');
  await page.getByRole('button', { name: 'Resume match' }).click();
  await expect(page.locator('#round-counter')).toHaveText('Vanish · Round 1');
  await square(page, 0).click();
  await expect(page.getByRole('dialog', { name: 'Player 2 wins!' })).toBeVisible();
  await page.getByRole('button', { name: 'Rematch', exact: true }).click();
  await expect(page.locator('#round-counter')).toHaveText('Vanish · Round 2');
  await expect(page.locator('#score dd')).toHaveText(['0', '0', '1']);
  await page.getByRole('button', { name: 'All modes' }).click();
  await mode(page, 'ai').click();
  await variant.selectOption('vanish');
  await page.getByText('Hard', { exact: true }).click();
  await page.getByRole('button', { name: 'Start battle' }).click();
  await square(page, 0).click();
  await expect(page.locator('.cell[data-mark="O"]')).toHaveCount(1);
});

test('every winning line grows from its first square through its last on a stationary board', async ({ page }) => {
  await startLocal(page);
  const board = page.locator('#board');
  const lines = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
  for (const [first, middle, last] of lines) {
    const others = Array.from({ length: 9 }, (_, i) => i).filter(i => ![first, middle, last].includes(i));
    for (const i of [first, others[0], middle, others[1]]) await square(page, i).click();
    const before = await board.boundingBox();
    await square(page, last).click();
    const frames = await page.locator('#strike').evaluate(line => {
      const animation = line.getAnimations()[0];
      animation.pause();
      const duration = Number(animation.effect!.getComputedTiming().duration);
      return [0, .5, 1].map(progress => {
        animation.currentTime = duration * progress;
        return line.getBoundingClientRect().toJSON() as DOMRect;
      });
    });
    const [start, halfway, end] = frames;
    expect(Math.max(start.width, start.height)).toBeLessThan(5);
    const length = (rect: DOMRect) => Math.hypot(rect.width, rect.height);
    expect(length(halfway)).toBeGreaterThan(length(end) * .3);
    expect(length(halfway)).toBeLessThan(length(end) * .95);
    const sign = Math.sign(last % 3 - first % 3);
    // The starting cap stays fixed while the other end travels across the cells.
    const startEdge = sign < 0 ? 'right' : 'left';
    expect(Math.abs(halfway[startEdge] - end[startEdge])).toBeLessThan(1);
    expect(Math.abs(halfway.top - end.top)).toBeLessThan(1);
    const center = (await square(page, middle).boundingBox())!;
    expect(Math.abs(end.x + end.width / 2 - center.x - center.width / 2)).toBeLessThan(1);
    expect(Math.abs(end.y + end.height / 2 - center.y - center.height / 2)).toBeLessThan(1);
    await expect(page.locator('#result-dialog')).toBeVisible();
    expect(await board.boundingBox()).toEqual(before);
    await page.getByRole('button', { name: 'Rematch' }).click();
    expect(await board.boundingBox()).toEqual(before);
  }
});

test('a long winner name fits beside the result with reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 650 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const winner = 'W'.repeat(20);
  await startLocal(page, winner);
  for (const i of [2, 0, 4, 1]) await square(page, i).click();
  const board = await page.locator('#board').boundingBox();
  await square(page, 6).click();
  await expect(page.locator('#turn-status')).toHaveText(winner + ' wins the round!');
  await expect(page.locator('#strike')).toBeVisible();
  expect(await page.locator('#strike').evaluate(line => line.getAnimations().length)).toBe(0);
  expect(await page.locator('#board').boundingBox()).toEqual(board);
});

test('a manually dismissed result stays closed when the animation finishes', async ({ page }) => {
  await page.clock.install();
  await startLocal(page);
  for (const i of [0, 3, 1, 4]) await square(page, i).click();
  // Open the result in the same task as the last move, before the automatic offer.
  await page.evaluate(() => {
    document.querySelectorAll<HTMLButtonElement>('.cell')[2].click();
    document.querySelector<HTMLButtonElement>('#result-button')!.click();
  });
  const result = page.getByRole('dialog', { name: 'Emu wins!' });
  await expect(result).toHaveAccessibleDescription('Nova gets X and goes first in the rematch.');
  await page.keyboard.press('Escape');
  await page.clock.fastForward(1000);
  await expect(result).toBeHidden();
  await page.getByRole('button', { name: 'Round result' }).click();
  await expect(result).toBeVisible();
});

test('How to play stays readable until dismissed when a round ends', async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 568, height: 320 });
  await startLocal(page);
  for (const i of [0, 3, 1, 4]) await square(page, i).click();
  await page.evaluate(() => {
    document.querySelectorAll<HTMLButtonElement>('.cell')[2].click();
    document.querySelector<HTMLButtonElement>('[aria-controls="rules-dialog"]')!.click();
  });
  await page.clock.fastForward(1000);
  const dialog = page.getByRole('dialog', { name: 'How to play' });
  await expect(dialog.getByRole('heading')).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('button', { name: 'Got it' })).toBeInViewport({ ratio: 1 });
  await expect(dialog).toContainText('without a winner');
  await expect(dialog).toContainText('your oldest mark fades');
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Got it' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Emu wins!' })).toBeVisible();
  await page.getByRole('button', { name: 'Rematch' }).click();
  await expect(page.locator('#turn-status')).toHaveText('Nova’s turn · X');
});

test('draw uses its own dialog and can return to the board', async ({ page }) => {
  await startLocal(page);
  for (const i of [0, 1, 2, 4, 3, 5, 7, 6, 8]) await square(page, i).click();
  const result = page.getByRole('dialog', { name: 'It’s a draw!' });
  await expect(result).toBeVisible();
  await expect(result.locator('#result-draw')).toBeVisible();
  await expect(page.locator('#strike')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(result).toBeHidden();
  await expect(page.locator('#score dd')).toHaveText(['0', '1', '0']);
  await page.getByRole('button', { name: 'Round result' }).click();
  await expect(result).toBeVisible();
});

test('T-3PO replies, sound preference persists, keyboard navigates the board', async ({ page }) => {
  await visit(page);
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  const sound = dialog.getByRole('combobox', { name: 'Sound', exact: true });
  await expect(page.getByRole('banner').getByRole('button', { name: 'Sound' })).toHaveCount(0);
  await settings.click();
  await expect(sound).toHaveValue('on');
  await expect(sound.locator('option')).toHaveText(['On', 'Off']);
  await sound.selectOption('off');
  await page.reload();
  await expectPlayReady(page);
  await settings.click();
  await expect(sound).toHaveValue('off');
  await sound.focus();
  await page.keyboard.press('ArrowUp');
  await expect(sound).toHaveValue('on');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await mode(page, 'ai').click();
  await page.getByRole('radio', { name: 'Hard' }).check({ force: true });
  await expect(page.locator('#difficulty-hint')).toContainText('perfect game');
  await page.getByRole('button', { name: 'Start battle' }).click();
  await square(page, 0).focus();
  await page.keyboard.press('ArrowRight');
  await expect(square(page, 1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(square(page, 1)).toHaveAttribute('aria-label', /^Square 2, X(, last move)?$/);
  await expect(page.getByRole('button', { name: /Square \d, O/ })).toHaveCount(1);
});

test('manifest, icons, install eligibility, and offline play under the Pages scope', async ({ page, context, baseURL }) => {
  await openPublicLink(page, publicGameUrl, baseURL!);
  await expect(page).toHaveURL(baseURL!);
  await page.evaluate(async () => {
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Service worker unavailable')), 10000)),
    ]);
  });
  await page.reload();
  const session = await context.newCDPSession(page);
  const response = await session.send('Page.getInstallabilityErrors');
  expect(response.installabilityErrors).toEqual([]);
  const details = await page.evaluate(async () => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!;
    const manifest = await (await fetch(link.href)).json();
    const icons = await Promise.all(manifest.icons.map(async (icon: { src: string }) => {
      const response = await fetch(new URL(icon.src, link.href));
      return response.ok && response.headers.get('content-type')?.includes('image/png');
    }));
    return {
      id: new URL(manifest.id, link.href).href,
      start: new URL(manifest.start_url, link.href).href,
      scope: new URL(manifest.scope, link.href).href,
      display: manifest.display, icons,
      worker: navigator.serviceWorker.controller?.scriptURL,
    };
  });
  expect(details).toMatchObject({ id: baseURL, start: new URL('#from=tictactoe-app', baseURL).href, scope: baseURL, display: 'standalone', icons: [true, true, true], worker: new URL('sw.js', page.url()).href });
  await context.setOffline(true);
  await startLocal(page);
  await square(page, 0).click();
  await expect(square(page, 0)).toHaveAttribute('aria-label', 'Square 1, X, last move');
  await page.getByRole('button', { name: 'All modes' }).click();
  await mode(page, 'ai').click();
  await page.getByRole('button', { name: 'Start battle' }).click();
  await square(page, 0).click();
  await expect(page.getByRole('button', { name: /Square \d, O/ })).toHaveCount(1);
});

test('install popup opens on request, calls the native prompt, and stays hidden after installation', async ({ page }) => {
  await page.addInitScript(() => {
    // The browser can confirm this installation in the new document after reload.
    Object.defineProperty(navigator, 'getInstalledRelatedApps', {
      value: async () => sessionStorage.getItem('test-installed')
        ? [{ platform: 'webapp', url: new URL('manifest.webmanifest', location.href).href }] : [],
    });
    window.addEventListener('beforeinstallprompt', event => {
      event.preventDefault();
      event.stopImmediatePropagation();
    });
    Object.defineProperty(navigator, 'install', {
      configurable: true,
      value: () => {
        document.documentElement.dataset.install = String(navigator.userActivation.isActive);
        sessionStorage.setItem('test-installed', 'yes');
        window.dispatchEvent(new Event('appinstalled'));
        return Promise.resolve();
      },
    });
  });
  await page.goto('./');
  await expectPlayReady(page);
  await page.locator('#install-button').click();
  const dialog = page.getByRole('dialog', { name: 'Install Tic Tac Toe' });
  await dialog.getByRole('button', { name: 'Install app' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-install', 'true');
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Install app', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Install', exact: true })).toHaveCount(0);
  await expect(dialog).toBeHidden();
});

test('Chromium install fallback honors a declined prompt', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'install', { value: undefined }); });
  await visit(page);
  await page.evaluate(() => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: () => {
        document.documentElement.dataset.install = String(navigator.userActivation.isActive);
        return Promise.resolve();
      },
      userChoice: Promise.resolve({ outcome: 'dismissed' }),
    });
    window.dispatchEvent(event);
  });
  await page.getByRole('button', { name: 'Install', exact: true }).click();
  const guide = page.getByRole('dialog', { name: 'Install Tic Tac Toe' });
  await expect(guide.locator('#install-steps')).toBeHidden();
  await guide.getByRole('button', { name: 'Install app' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-install', 'true');
  await expect(guide.locator('#install-status')).toHaveText('Installation canceled. You can keep playing here.');
  await expect(guide.locator('#install-steps')).toBeVisible();
  await expect(guide.locator('#install-confirm')).toBeHidden();
  await dismissInstall(page);
  await expect(page.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
});

test('manual install instructions stay accessible from the toolbar and stay closed on the next visit', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'install', { value: undefined });
    Object.defineProperty(navigator, 'userAgent', { value: 'iPhone' });
    window.addEventListener('beforeinstallprompt', event => {
      event.preventDefault();
      event.stopImmediatePropagation();
    });
  });
  await page.goto('./');
  await expectPlayReady(page);
  await page.locator('#install-button').click();
  const dialog = page.getByRole('dialog', { name: 'Install Tic Tac Toe' });
  await expect(dialog).toContainText('Add to Home Screen');
  await page.keyboard.press('Escape');
  await mode(page, 'online').click();
  const install = page.getByRole('button', { name: 'Install', exact: true });
  await install.click();
  await expect(dialog.locator('#install-directions li')).toHaveText([
    'Open Tic Tac Toe in Safari and tap Share.',
    'Choose Add to Home Screen. Turn on Open as Web App if offered, then tap Add.',
  ]);
  await dismissInstall(page);
  await expect(page.locator('#setup-title')).toBeVisible();
  await page.reload();
  await expectPlayReady(page);

  await page.goto('./?room=abc23');
  await expect(page.locator('#join-code')).toHaveValue('ABC23');
  await expectPlayReady(page);
  await page.locator('#join-code').click();
  await expect(dialog).toBeHidden();
  await install.click();
  await expect(dialog).toContainText('Add to Home Screen');
  await dismissInstall(page);
  await expect(page.locator('#join-code')).toHaveValue('ABC23');
});

for (const installed of [false, true]) {
  test(`Android in-app install help works with ${installed ? 'a positive installed signal' : 'no native prompt'}`, async ({ page, context }) => {
    await page.addInitScript(value => {
      Object.defineProperty(navigator, 'install', { value: undefined });
      Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux; Android 16; Pixel; wv)' });
      Object.defineProperty(navigator, 'getInstalledRelatedApps', {
        value: async () => value ? [{ platform: 'webapp', url: new URL('manifest.webmanifest', location.href).href }] : [],
      });
      window.addEventListener('beforeinstallprompt', event => {
        event.preventDefault();
        event.stopImmediatePropagation();
      });
    }, installed);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('./');
    if (!installed) {
      await expectPlayReady(page);
      await page.locator('#install-button').click();
      await expect(page.getByRole('dialog', { name: 'Install Tic Tac Toe' })).toContainText('Open in Chrome');
      await dismissInstall(page);
    }
    await expect(page.locator('#install-dialog')).toBeHidden();
    const trigger = page.getByRole('button', { name: 'Install', exact: true });
    if (installed) {
      await expect(trigger).toHaveCount(0);
      return;
    }
    await trigger.click();
    const help = page.getByRole('dialog', { name: 'Install Tic Tac Toe' });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(help.locator('#install-directions li')).toHaveText([
      'Choose Open in Chrome in this window’s menu, or copy the game link below and open it in Chrome.',
      'Tap Chrome’s ⋮ menu, choose Install app or Add to Home screen, and follow the prompt.',
    ]);
    await expect(help.getByLabel('Game link')).toHaveValue(publicGameUrl);
    await help.getByRole('button', { name: 'Copy link' }).click();
    await expect(help.locator('#install-copy-status')).toHaveText('Link copied.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(publicGameUrl);
    await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async () => { throw new DOMException('Denied', 'NotAllowedError'); },
    }));
    await help.getByRole('button', { name: 'Copy link' }).click();
    await expect(help.locator('#install-copy-status')).toHaveText('Use your device’s Copy command to copy the selected link.');
    await expect(help.getByLabel('Game link')).toBeFocused();
    await help.getByRole('button', { name: 'Not now' }).click();
    await expect(trigger).toBeFocused();
  });
}

test('launching the installed game hides the install affordance', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { value: true }); });
  await page.goto('./#from=tictactoe-app');
  await expect(page.locator('#install-dialog')).toBeHidden();
  await expect(page.getByRole('button', { name: /install/i })).toHaveCount(0);
  await expect(mode(page, 'local')).toBeVisible();
});

test('start screen and playfield fit the narrowest phone layout', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await visit(page);
  const width = () => page.evaluate(() => document.documentElement.scrollWidth);
  expect(await width()).toBe(320);
  for (const height of [568, 480]) {
    await page.setViewportSize({ width: 320, height });
    await expect(mode(page, 'online')).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await mode(page, 'local').click();
  expect(await width()).toBe(320);
  await page.getByRole('button', { name: 'Start battle' }).click();
  expect(await width()).toBe(320);
  for (const [w, h] of [[320, 480], [568, 320], [667, 375], [844, 390], [390, 844], [768, 1024], [1024, 768], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width: w, height: h });
    const layout = await page.locator('#board').evaluate(board => {
      const rect = board.getBoundingClientRect();
      const slot = board.closest('.board-space')!.getBoundingClientRect();
      return { size: rect.width, height: rect.height, available: Math.min(slot.width, slot.height, 600),
        documentHeight: document.documentElement.scrollHeight, documentWidth: document.documentElement.scrollWidth };
    });
    expect(layout.size).toBeCloseTo(layout.height, 0);
    expect(layout.size).toBeCloseTo(layout.available, 0);
    expect(layout.size).toBeGreaterThan(150);
    if (w === 320) expect(layout.size).toBeGreaterThan(260);
    if (w === 1024) expect(layout.size).toBeGreaterThan(555);
    if (w > h && h <= 390) expect(layout.size).toBeGreaterThan(h * .88);
    if (w === 1920) expect(layout.size).toBe(600);
    expect(layout.documentWidth).toBe(w);
    expect(layout.documentHeight, `viewport ${w} × ${h}`).toBeLessThanOrEqual(h + 1);
  }
});

test('short landscape screens fit the menu, board and rematch through rotation', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 320 });
  await page.goto('./');
  await expectPlayReady(page);
  await page.locator('#install-button').click();
  await expect(page.getByRole('button', { name: 'Not now' })).toBeInViewport({ ratio: 1 });
  await dismissInstall(page);
  for (const value of ['ai', 'local', 'online'] as const) {
    await expect(mode(page, value)).toBeInViewport({ ratio: 1 });
  }
  await mode(page, 'online').click();
  await page.getByText('Join a friend', { exact: true }).click();
  const room = await page.locator('#join-code').boundingBox();
  const profile = await page.locator('#profile-one').boundingBox();
  expect(room!.x + room!.width).toBeLessThan(profile!.x);
  await expect(page.getByRole('button', { name: 'Join room' })).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'All modes' }).click();
  await mode(page, 'local').click();
  await expect(page.getByRole('button', { name: 'Start battle' })).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Start battle' }).click();
  const board = await page.locator('#board').boundingBox();
  const nav = await page.locator('.topbar').boundingBox();
  expect(board!.x).toBeGreaterThan(nav!.x + nav!.width);
  await expect(page.locator('#board')).toBeInViewport({ ratio: 1 });
  await square(page, 0).click();
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(square(page, 0)).toHaveAttribute('aria-label', 'Square 1, X, last move');
  await square(page, 3).click();
  await page.setViewportSize({ width: 568, height: 320 });
  for (const cell of [1, 4, 2]) await square(page, cell).click();
  const rematch = page.getByRole('button', { name: 'Rematch' });
  await expect(rematch).toBeInViewport({ ratio: 1 });
  expect(await page.locator('#board').boundingBox()).toEqual(board);
  await rematch.click();
  await expect(page.locator('#round-counter')).toHaveText('Round 2');
});

test('Share game opens the native sheet with the public link from setup, home, play and the result', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'share', {
    value: async (data: ShareData) => { document.documentElement.dataset.shared = data.url; },
  }));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('./?room=ABC23#invite');
  await expectPlayReady(page);
  async function checkShare(surface = page.getByRole('banner')) {
    const share = surface.getByRole('button', { name: 'Share game', exact: true });
    await expect(share).toBeInViewport({ ratio: 1 });
    await page.locator('html').evaluate(html => { delete html.dataset.shared; });
    await share.click();
    await expect(page.locator('html')).toHaveAttribute('data-shared', publicGameUrl);
  }
  await checkShare();
  await page.getByRole('button', { name: 'All modes' }).click();
  await checkShare();
  await page.setViewportSize({ width: 568, height: 320 });
  await mode(page, 'local').click();
  await checkShare();
  await page.getByRole('button', { name: 'Start battle' }).click();
  await square(page, 0).click();
  await checkShare();
  // An available update can put all toolbar actions on screen at once.
  await page.locator('#update-button').evaluate(button => { (button as HTMLButtonElement).hidden = false; });
  for (const [width, height] of [[1440, 900], [320, 568], [390, 844], [480, 320], [568, 320]]) {
    await page.setViewportSize({ width, height });
    const share = page.getByRole('banner').getByRole('button', { name: 'Share game' });
    const icon = share.locator('svg');
    const label = share.getByText('Share', { exact: true });
    await expect(icon).toBeInViewport({ ratio: 1 });
    await expect(icon.locator('circle')).toHaveCount(3);
    await expect(icon.locator('line, path')).toHaveCount(2);
    if (height === 320) {
      await expect(label).toBeHidden();
      await checkShare();
    } else {
      await expect(label).toBeInViewport({ ratio: 1 });
      const iconBox = (await icon.boundingBox())!;
      const labelBox = (await label.boundingBox())!;
      expect(iconBox.x + iconBox.width).toBeLessThan(labelBox.x);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const controls = page.locator('.toolbar button:visible');
    await expect(controls.last()).toHaveAccessibleName('Settings');
    const row = (await share.boundingBox())!.y;
    for (const control of await controls.all()) {
      await expect(control).toBeInViewport({ ratio: 1 });
      expect((await control.boundingBox())!.y).toBeCloseTo(row, 0);
      await control.click({ trial: true });
    }
  }
  for (const i of [3, 1, 4, 2]) await square(page, i).click();
  await expect(page.locator('#result-dialog')).toBeVisible();
  await checkShare(page.locator('#result-dialog'));
});

test('Share game handles cancellation, clipboard copying and manual copying', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: async () => { throw new DOMException('Cancelled', 'AbortError'); } });
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (text: string) => {
        if (document.documentElement.dataset.denyCopy) throw new DOMException('Denied', 'NotAllowedError');
        document.documentElement.dataset.copied = text;
      },
    } });
  });
  await visit(page);
  const share = page.getByRole('button', { name: 'Share game' });
  const dialog = page.getByRole('dialog', { name: 'Share Tic Tac Toe' });
  await share.click();
  await expect(dialog).toBeHidden();
  await page.evaluate(() => { Object.defineProperty(navigator, 'share', { value: undefined }); });
  await share.click();
  const link = dialog.getByLabel('Game link');
  await expect(link).toHaveValue(publicGameUrl);
  await dialog.getByRole('button', { name: 'Copy link' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-copied', publicGameUrl);
  await expect(dialog.getByRole('status')).toHaveText('Game link copied.');
  await page.locator('html').evaluate(html => { html.dataset.denyCopy = 'true'; });
  await dialog.getByRole('button', { name: 'Copy link' }).click();
  await expect(link).toBeFocused();
  await expect(dialog.getByRole('status')).toContainText('selected link');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(share).toBeFocused();
});

test('online setup keeps host and join actions distinct and routes invites to Join', async ({ page }) => {
  await visit(page);
  await mode(page, 'online').click();
  await expect(page.getByRole('button', { name: 'Create private room' })).toBeVisible();
  await expect(page.getByLabel('Room code', { exact: true })).toBeHidden();
  await page.getByText('Join a friend', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Create private room' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Join room' }).click();
  await expect(page.locator('#join-error')).toContainText('five-character');
  await expect(page.locator('#join-code')).toBeFocused();
  await expect(page.locator('#join-code')).toHaveAttribute('aria-invalid', 'true');
  await page.getByText('Host a game', { exact: true }).click();
  await expect(page.locator('#join-error')).toBeEmpty();
  await expect(page.locator('#join-code')).not.toHaveAttribute('aria-invalid');
  await page.goto('./?room=ABC23');
  await expectPlayReady(page);
  await expect(page.getByRole('radio', { name: 'Join a friend' })).toBeChecked();
  await expect(page.getByLabel('Room code', { exact: true })).toHaveValue('ABC23');
  await page.evaluate(() => { location.hash = 'room=DEF45'; });
  await expectPlayReady(page);
  await expect(page.getByLabel('Room code', { exact: true })).toHaveValue('DEF45');
  await expect(page.locator('#install-dialog')).toBeHidden();
});

test('offline invite explains the network failure and preserves a valid code', async ({ page, context }) => {
  await page.goto('./?room=ABC23');
  await expectPlayReady(page);
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Join room' }).click();
  const error = page.locator('#join-error');
  await expect(error).toContainText('offline');
  await expect(error).toBeFocused();
  await expect(error).toBeInViewport();
  await expect(page.locator('#join-code')).toHaveValue('ABC23');
  await expect(page.locator('#join-code')).not.toHaveAttribute('aria-invalid');
});

test('a shared waiting room survives suspension and relaunch and clears on exit', async ({ page, context, isMobile }) => {
  const registrations: string[] = [];
  let owner: string | null = null;
  let signaling: WebSocketRoute;
  await context.routeWebSocket(/\/peerjs\?/, socket => {
    signaling = socket;
    const params = new URL(socket.url()).searchParams;
    registrations.push(params.get('id')!);
    owner ??= params.get('token');
    socket.send(JSON.stringify({ type: params.get('token') === owner ? 'OPEN' : 'ID-TAKEN' }));
  });
  await context.addInitScript(standalone => {
    if (standalone) Object.defineProperty(navigator, 'standalone', { value: true });
    Object.defineProperty(navigator, 'share', { value: (data: ShareData) => {
      document.documentElement.dataset.shared = data.url;
      return new Promise(resolve => window.addEventListener('pageshow', resolve, { once: true }));
    } });
  }, isMobile);
  await page.goto(isMobile ? './#from=tictactoe-app' : './');
  if (!isMobile) await expectPlayReady(page);
  await mode(page, 'online').click();
  await page.getByRole('button', { name: 'Create private room' }).click();
  await expect(page.locator('#room-qr')).toBeVisible();
  const invite = await page.locator('#invite-link').inputValue();
  const code = await page.locator('#room-code').innerText();
  expect(invite).toBe(publicInvite(code));
  await page.getByRole('button', { name: 'Share game' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-shared', publicGameUrl);
  await page.locator('#share-room').click();
  await expect(page.locator('html')).toHaveAttribute('data-shared', invite);
  await signaling!.close({ code: 1001, reason: 'Connection interrupted' });
  await expect.poll(() => registrations.length).toBe(2);
  await expect(page.locator('#room-status')).toContainText('Waiting for a friend');
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  await expect.poll(() => registrations.length).toBe(3);
  await expect(page.locator('#room-status')).toContainText('Waiting for a friend');
  const restored = isMobile ? await context.newPage() : page;
  if (isMobile) await page.close();
  await restored.goto(isMobile ? './#from=tictactoe-app' : './');
  if (!isMobile) await expectPlayReady(restored);
  await expect(restored.locator('#room-status')).toContainText('Waiting for a friend');
  await expect(restored.locator('#invite-link')).toHaveValue(invite);
  await expect(restored.locator('#install-dialog')).toBeHidden();
  expect(registrations).toEqual(Array(4).fill('chrisawad-tic-tac-toe-v2-room-' + code));
  await restored.locator('#room-back').click();
  await restored.reload();
  await expect(restored.locator('#home')).toBeVisible();
});

test('opening a second installed window preserves the waiting room in the original', async ({ page, context }) => {
  await context.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  let connections = 0;
  await context.routeWebSocket(/\/peerjs\?/, socket => {
    connections++;
    socket.send(JSON.stringify({ type: 'OPEN' }));
  });
  await page.goto('./#from=tictactoe-app');
  await mode(page, 'online').click();
  await page.getByRole('button', { name: 'Create private room' }).click();
  await expect(page.locator('#room-qr')).toBeVisible();
  const invite = await page.locator('#invite-link').inputValue();
  const other = await context.newPage();
  await other.goto('./');
  await expect(other.locator('#join-error')).toContainText('another game window');
  expect(connections).toBe(1);
  await other.close();
  await page.reload();
  await expect(page.locator('#room-status')).toContainText('Waiting for a friend');
  await expect(page.locator('#invite-link')).toHaveValue(invite);
  expect(connections).toBe(2);
});

test('an older saved room with an occupied code offers a new invite immediately', async ({ page, context }) => {
  await page.goto('./');
  await page.evaluate(() => sessionStorage.setItem('ttt:waiting-host', JSON.stringify({
    code: 'ABC23', profile: { name: 'Host', color: 'violet' }, savedAt: Date.now(),
  })));
  let attempts = 0;
  await context.routeWebSocket(/\/peerjs\?/, socket => {
    const occupied = new URL(socket.url()).searchParams.get('id')?.endsWith('ABC23');
    if (occupied) attempts++;
    socket.send(JSON.stringify({ type: occupied ? 'ID-TAKEN' : 'OPEN' }));
  });
  await page.reload();
  await expect(page.locator('#join-error')).toContainText('create a new room and share its new invite');
  await expectPlayReady(page);
  expect(attempts).toBe(1);
  await page.getByRole('button', { name: 'Create private room' }).click();
  await expect(page.locator('#room-qr')).toBeVisible();
  await expect(page.locator('#room-code')).not.toHaveText('ABC23');
});

const testRelay = process.env.TEST_TURN_URL;
const liveRelay = process.env.LIVE_TURN_TEST === '1';
const requireRelay = Boolean(testRelay) || liveRelay;
const testWorker = testRelay && process.env.TEST_TURN_WORKER_URL;
const isolatedRelayTest = !process.env.LIVE_ROOM_TEST && !process.env.PLAY_URL;
const routeCases = isolatedRelayTest ? ['direct', 'failed private', 'stalled public'] : [testWorker || liveRelay ? 'failed private' : 'direct'];
for (const scenario of routeCases) {
  const publicSearch = scenario === 'stalled public';
  const retryThroughRelay = scenario !== 'direct';
  const routeTest = publicSearch ? 'a public search with stalled direct ICE verifies each seat once and starts the game'
    : retryThroughRelay ? 'a failed first connection automatically recovers through the relay'
    : requireRelay ? 'two browsers show a relayed game connection' : 'two browsers can play directly with an unresolvable relay and no STUN server';
  test(routeTest, async ({ page, playwright, isMobile, baseURL }) => {
    test.skip(!isolatedRelayTest && !process.env.LIVE_ROOM_TEST, 'Requires a signaling server');
    test.setTimeout(65_000);
    const secondBrowser = await playwright.chromium.launch();
    try {
      const guest = await secondBrowser.newPage({ isMobile, baseURL });
      let requests = 0, admissions = 0, commitment = '', joined = false;
      let directJoin = '', answeredAt = 0, requestedRelayAt = 0;
      if (publicSearch) guest.on('websocket', socket => {
        socket.on('framesent', ({ payload }) => {
          const frame = JSON.parse(String(payload));
          if (frame.type !== 'OFFER') return;
          const meta = frame.payload.metadata;
          if (meta?.type === 'join' && !meta.relayMatch) directJoin = frame.payload.connectionId;
          if (meta?.phase === 'request' && meta.purpose === 'join') requestedRelayAt = Date.now();
        });
        socket.on('framereceived', ({ payload }) => {
          const frame = JSON.parse(String(payload));
          if (frame.type === 'ANSWER' && frame.payload.connectionId === directJoin) answeredAt = Date.now();
        });
      });
      const minted = new Set<string>();
      for (const playerPage of [page, guest]) {
        const servers = [{ urls: testRelay || 'turn:relay.invalid:3478', username: process.env.TEST_TURN_USER || 'test', credential: process.env.TEST_TURN_PASSWORD || 'test' }];
        const config: RTCConfiguration = {};
        if (requireRelay && !retryThroughRelay) config.iceTransportPolicy = 'relay';
        if (isolatedRelayTest && !retryThroughRelay) config.iceServers = servers;
        if (testWorker || isolatedRelayTest) {
          const seat = playerPage === page ? 'host' : 'guest';
          await playerPage.route("https://challenges.cloudflare.com/turnstile/v0/api.js*", route => route.fulfill({
            contentType: "text/javascript", body: `window.turnstile = {
              render(element, options) {
                if (options.sitekey !== 'fixture-sitekey' || options.action !== 'game_relay') throw Error('Unexpected widget');
                document.documentElement.dataset.verifications = String(Number(document.documentElement.dataset.verifications || 0) + 1);
                queueMicrotask(() => options.callback(options.cData));
                return 'widget';
              },
              remove() {}
            }; window[new URL(document.currentScript.src).searchParams.get('onload')]();`,
          }));
          await playerPage.route((testWorker || '**/test-turn-credentials').replace(/\/$/, '') + '/**', async route => {
            requests++;
            const path = new URL(route.request().url()).pathname.split('/').pop();
            const body = route.request().postDataJSON();
            const ok = (json: object) => route.fulfill({ json });
            if (path === 'matches' && seat === 'host' && body.game === 'chrisawad-tic-tac-toe-v2' && body.hostPeer !== body.guestPeer) {
              admissions++;
              commitment = body.guestCommitment;
              return ok({ match: 'mock-match', session: 'host-session', sitekey: 'fixture-sitekey' });
            }
            if (body.match === 'mock-match' && path === 'join' && seat === 'guest' &&
                createHash('sha256').update(body.secret).digest('hex') === commitment) {
              joined = true;
              return ok({ session: 'guest-session', sitekey: 'fixture-sitekey' });
            }
            if (body.match === 'mock-match' && body.session === seat + '-session') {
              if (path === 'ticket') return joined ? ok({ ticket: seat + '-ticket' }) : route.fulfill({ status: 409 });
              if (path === 'credentials' && joined && body.ticket === seat + '-ticket' &&
                  body.turnstileToken === createHash('sha256').update(body.match + ':' + body.session).digest('hex') && !minted.has(seat)) {
                minted.add(seat);
                return ok({ iceServers: isolatedRelayTest ? [{ ...servers[0], username: seat }] : servers });
              }
            }
            return route.fulfill({ status: 403 });
          });
        } else if (!liveRelay) {
          config.iceServers = servers;
        }
        await playerPage.addInitScript(({ overrides, interruptFirstAnswer, simulateRelay, stallDirect }) => {
          const configFor = (config?: RTCConfiguration) => {
            if (simulateRelay && config?.iceTransportPolicy === 'relay') {
              document.documentElement.dataset.relaySeat = config.iceServers?.find(s => s.username)?.username;
              return { iceTransportPolicy: 'all' as const, iceServers: [] };
            }
            // Signaling works, but neither device has candidates for a direct data channel.
            if (stallDirect) return { iceTransportPolicy: 'relay' as const, iceServers: [] };
            return { ...config, ...overrides };
          };
          window.RTCPeerConnection = class extends RTCPeerConnection {
            constructor(config?: RTCConfiguration) {
              super(configFor(config));
            }
            override setConfiguration(config?: RTCConfiguration) {
              super.setConfiguration(configFor(config));
            }
            override async setRemoteDescription(description: RTCSessionDescriptionInit) {
              await super.setRemoteDescription(description);
              if (interruptFirstAnswer && description.type === 'answer') {
                interruptFirstAnswer = false;
                Object.defineProperty(this, 'iceConnectionState', { value: 'failed' });
                this.dispatchEvent(new Event('iceconnectionstatechange'));
              }
            }
          };
        }, { overrides: config, interruptFirstAnswer: retryThroughRelay && !publicSearch && playerPage === guest,
          simulateRelay: isolatedRelayTest, stallDirect: publicSearch });
      }
      await visit(page);
      await mode(page, 'online').click();
      if (publicSearch) await page.getByText('Public match', { exact: true }).click();
      await page.getByRole('button', { name: publicSearch ? 'Find public game' : 'Create private room' }).click();
      await expect(page.locator('#room-qr')).toBeVisible();
      expect(requests).toBe(0);
      if (publicSearch) {
        await visit(guest);
        await mode(guest, 'online').click();
        await guest.getByText('Public match', { exact: true }).click();
        await guest.getByRole('button', { name: 'Find public game' }).click();
      } else {
        await openPublicLink(guest, await page.locator('#invite-link').inputValue(), baseURL!);
        await expectPlayReady(guest);
        await guest.getByRole('button', { name: 'Join room' }).click();
      }
      if (retryThroughRelay) await expect(guest.locator('#room-status')).toContainText('Retrying through the backup relay', { timeout: 15_000 });
      await expect(page.locator('#turn-status')).toHaveText('Your turn · X', { timeout: 42_000 });
      for (const device of [page, guest]) {
        await expect(device.locator('#connection-route')).toHaveText(requireRelay ? 'Via relay' : 'Direct');
        await expect(device.locator('#connection-route')).toBeInViewport({ ratio: 1 });
      }
      if (retryThroughRelay && (testWorker || isolatedRelayTest)) {
        expect(admissions).toBe(1);
        expect([...minted].sort()).toEqual(['guest', 'host']);
        for (const device of [page, guest]) await expect(device.locator('html')).toHaveAttribute('data-verifications', '1');
        if (publicSearch) {
          expect(answeredAt).toBeGreaterThan(0);
          expect(requestedRelayAt - answeredAt).toBeGreaterThanOrEqual(5500);
          expect(requestedRelayAt - answeredAt).toBeLessThan(12_000);
        }
        if (isolatedRelayTest) {
          await expect(page.locator('html')).toHaveAttribute('data-relay-seat', 'host');
          await expect(guest.locator('html')).toHaveAttribute('data-relay-seat', 'guest');
        }
      } else if (isolatedRelayTest) expect(requests).toBe(0);
      if (isMobile) {
        await page.setViewportSize({ width: 568, height: 320 });
        await expect(page.locator('#connection-route')).toBeInViewport({ ratio: 1 });
        await expect(page.locator('#board')).toBeInViewport({ ratio: 1 });
      }
      await square(page, 4).click();
      await expect(guest.locator('#turn-status')).toHaveText('Your turn · O');
    } finally {
      await secondBrowser.close();
    }
  });
}

test('real online room carries a game and rematch between two browser contexts', async ({ page, browser, baseURL }) => {
  test.skip(!process.env.LIVE_ROOM_TEST, 'Live online room smoke test');
  test.setTimeout(85_000);
  await visit(page);
  await mode(page, 'online').click();
  await name(page, 'one').fill('Host');
  const registration = page.waitForEvent('websocket', socket => new URL(socket.url()).searchParams.has('token'));
  await page.getByRole('button', { name: 'Create private room' }).click();
  const registrationUrl = (await registration).url();
  const code = page.locator('#room-code');
  await expect(code).toHaveText(/^[A-Z2-9]{5}$/, { timeout: 24000 });
  await expect(page.locator('#room-qr')).toBeVisible();
  const invite = await page.locator('#invite-link').inputValue();
  const sharedCode = (await code.textContent())!;
  expect(invite).toBe(publicInvite(sharedCode));
  const hostTab = await page.context().newCDPSession(page);
  await page.context().setOffline(true);
  await expect(page.locator('#room-status')).toContainText('back online');
  await hostTab.send('Page.setWebLifecycleState', { state: 'frozen' });
  const guest = await browser.newPage();
  let staleSocket: WebSocket | undefined;
  try {
    await openPublicLink(guest, invite, baseURL!);
    await expectPlayReady(guest);
    await expect(guest.locator('#join-code')).toHaveValue(sharedCode);
    await name(guest, 'one').fill('Guest');
    await guest.locator('#profile-one').getByRole('radio', { name: 'violet' }).check({ force: true });
    await guest.getByRole('button', { name: 'Join room' }).click();
    await expect(guest.locator('#room-status')).toContainText('Waiting for the host', { timeout: 24000 });
    // Keep this test host's registration occupied, as if its phone lost the socket
    // without the service noticing. It stays registered while the host resumes.
    staleSocket = new WebSocket(registrationUrl);
    await new Promise<void>((resolve, reject) => {
      staleSocket!.onmessage = event => JSON.parse(String(event.data)).type === 'OPEN'
        ? resolve() : reject(new Error('The test registration was refused'));
      staleSocket!.onerror = () => reject(new Error('The test registration could not connect'));
    });
    await hostTab.send('Page.setWebLifecycleState', { state: 'active' });
    await page.context().setOffline(false);
    await page.reload();
    await expectPlayReady(page);
    await expect(page.locator('#invite-link')).toHaveValue(invite);
    await expect(page.locator('#turn-status')).toHaveText('Your turn · X', { timeout: 24000 });
    await expect(guest.locator('#turn-status')).toHaveText('Host’s turn · X');
    const playerColors = (p: Page) => p.locator('.player-card').evaluateAll(cards =>
      cards.map(card => (card as HTMLElement).style.getPropertyValue('--player')));
    const assigned = await playerColors(page);
    expect(assigned[0]).toBe('#ad98ff');
    expect(assigned[1]).not.toBe(assigned[0]);
    expect(await playerColors(guest)).toEqual(assigned);
    for (const [player, cell] of [[page, 0], [guest, 3], [page, 1], [guest, 4], [page, 2]] as const) {
      await square(player, cell).click();
    }
    const hostResult = page.getByRole('dialog', { name: 'Host wins!' });
    const guestResult = guest.getByRole('dialog', { name: 'Host wins!' });
    await expect(hostResult).toBeVisible();
    await expect(guestResult).toBeVisible();
    await hostResult.getByRole('button', { name: 'Rematch' }).click();
    await expect(hostResult).toContainText('Waiting for your opponent');
    await guestResult.getByRole('button', { name: 'Rematch' }).click();
    await expect(guest.locator('#turn-status')).toHaveText('Your turn · X');
    await expect(page.locator('#round-counter')).toHaveText('Round 2');
    await expect(guest.locator('#score dd')).toHaveText(['1', '0', '0']);
    expect(await playerColors(guest)).toEqual(assigned);
    await guest.getByRole('button', { name: 'Leave room' }).click();
    await guest.getByRole('dialog').getByRole('button', { name: 'Leave room', exact: true }).click();
    await expect(page.locator('#join-error')).toContainText('Your opponent left the room.');
  } finally {
    staleSocket?.close();
    await guest.close();
  }
});

test('local setup names the chosen color and the turn follows the latest move', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await visit(page);
  await mode(page, 'local').click();
  await page.locator('#profile-one').getByRole('radio', { name: 'gold' }).check({ force: true });
  await expect(page.locator('#profile-one .selected-color')).toHaveText('gold');
  const start = page.getByRole('button', { name: 'Start battle' });
  await expect(start).toBeInViewport({ ratio: 1 });
  await start.click();
  await expect(page.locator('#players small')).toHaveText(['To move', 'Waiting']);
  await square(page, 0).click();
  await expect(page.locator('#players small')).toHaveText(['Waiting', 'To move']);
  await square(page, 3).click();
  await expect(page.locator('.cell.last')).toHaveAccessibleName('Square 4, O, last move');
  await expect(square(page, 0)).toHaveAccessibleName('Square 1, X');
});
