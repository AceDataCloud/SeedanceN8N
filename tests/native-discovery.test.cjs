const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Seedance } = require('../dist/nodes/Seedance/Seedance.node.js');

test('the installed node retains its workflow identifier and exposes brand search/help metadata', () => {
	const description = new Seedance().description;
	assert.equal(description.name, 'seedance');
	assert.deepEqual(description.inputs, ['main']);
	assert.equal(description.usableAsTool, true);
	assert.ok(description.codex.alias.includes('seedance'));
	assert.ok(description.codex.resources.credentialDocumentation[0].url.endsWith('#credentials'));
	assert.ok(description.codex.resources.primaryDocumentation[0].url.endsWith('#use-the-node'));
});

test('n8n exposes optional generation controls through Options on new nodes', () => {
	const { properties, version } = new Seedance().description;
	assert.deepEqual(version, [1, 1.1]);
	const optional = ['model', 'duration', 'resolution', 'ratio'];
	const legacy = properties.filter((field) => optional.includes(field.name));
	assert.equal(legacy.length, optional.length);
	for (const field of legacy) assert.deepEqual(field.displayOptions.show['@version'], [1]);
	const options = properties.find(
		(field) => field.name === 'options' && field.displayOptions.show['@version'].includes(1.1),
	);
	assert.ok(options);
	assert.deepEqual(options.options.map((field) => field.name).slice(0, 4), optional);
	for (const field of legacy) {
		assert.equal(options.options.find((item) => item.name === field.name).default, field.default);
	}
	assert.equal(properties.find((field) => field.name === 'imageUrl').required, true);
});
