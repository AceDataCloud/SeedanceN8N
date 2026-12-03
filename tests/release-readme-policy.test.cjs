const { test } = require('node:test');
const assert = require('node:assert/strict');
const { expectedKeyGuide, versionAtLeast } = require('../scripts/release-readme-policy.cjs');

test('release verification follows the key setup guidance for each published version', () => {
	for (const version of ['0.1.3', '0.1.4', '0.1.5']) {
		assert.deepEqual(expectedKeyGuide(version), ['Initialize General Application']);
	}
	assert.deepEqual(expectedKeyGuide('0.1.6'), ['General application']);
	for (const version of ['0.1.7', '0.1.8', '1.0.0']) {
		assert.deepEqual(expectedKeyGuide(version), ['General application', 'Create API Key']);
	}
	assert.equal(versionAtLeast('0.1.3', [0, 1, 4]), false);
	assert.equal(versionAtLeast('0.1.4', [0, 1, 4]), true);
});
