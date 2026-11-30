import { expect, test } from '@playwright/test';

import { bootstrapDatabase } from './helpers/bootstrap';

// The Anthropic setup form loads the models the key can use (GET /v1/models)
// when the Model field is opened, instead of the name being typed. The API is
// mocked on the app's own origin through the Base URL field, so no key or
// request leaves the browser.

const MOCK_PATH = '/__mock-anthropic';
const PLACEHOLDER_KEY = 'e2e-placeholder-key';

test('Anthropic profile lists the models from the Models API', async ({ page, context }) => {
  const modelRequests: Array<{ url: URL; apiKey: string | undefined }> = [];
  await context.route(`**${MOCK_PATH}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/v1/models') && request.method() === 'GET') {
      modelRequests.push({ url, apiKey: request.headers()['x-api-key'] });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            { type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
            { type: 'model', id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' },
            { type: 'model', id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' },
          ],
          has_more: false,
          first_id: 'claude-opus-5-5',
          last_id: 'claude-haiku-5-5',
        }),
      });
      return;
    }
    await route.fulfill({ status: 404, body: 'not mocked' });
  });

  await page.setViewportSize({ width: 1700, height: 900 });
  await bootstrapDatabase(page);
  const mockBaseUrl = `${new URL(page.url()).origin}${MOCK_PATH}`;

  await page.getByTestId('ai-launcher-button').click();
  await page.getByTestId('ai-tab-setup').click();
  await page.getByTestId('ai-setup-tab-cloud').click();
  await page.getByTestId('ai-provider-add').click();

  // Anthropic is the default provider of a new cloud profile.
  await page.getByTestId('ai-provider-base-url').fill(mockBaseUrl);
  await page.getByTestId('ai-provider-api-key').fill(PLACEHOLDER_KEY);
  await page.getByTestId('ai-provider-model').fill('');
  await expect(page.getByText('Open the list to load the models available, or type a name.')).toBeVisible();
  expect(modelRequests).toHaveLength(0);

  await page.getByTestId('ai-provider-form').getByRole('button', { name: 'Open' }).click();
  const opus = page.getByTestId('ai-provider-model-option-claude-opus-5-5');
  await expect(opus).toContainText('Claude Opus 5.5');
  await expect(opus).toContainText('claude-opus-5-5');
  await expect(page.getByRole('option')).toHaveCount(3);
  expect(modelRequests).toHaveLength(1);
  expect(modelRequests[0].url.searchParams.get('limit')).toBe('1000');
  expect(modelRequests[0].apiKey).toBe(PLACEHOLDER_KEY);

  // The test filled the first model into the empty field; pick another one.
  await page.getByTestId('ai-provider-model-option-claude-haiku-5-5').click();
  await expect(page.getByTestId('ai-provider-model')).toHaveValue('claude-haiku-5-5');
  await expect(page.getByText('3 models available on the server. Pick one or type a name.')).toBeVisible();

  await page.getByTestId('ai-provider-test').click();
  const status = page.getByTestId('ai-provider-test-status');
  await expect(status).toHaveAttribute('data-ok', 'true');
  await expect(status).toContainText('Connected (claude-haiku-5-5)');

  await page.getByTestId('ai-provider-save').click();
  await expect(page.getByTestId('ai-provider-list')).toContainText('claude-haiku-5-5');
});
