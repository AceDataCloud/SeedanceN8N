const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Seedance } = require('../dist/nodes/Seedance/Seedance.node.js');
const { taskResult } = require('../dist/nodes/Seedance/helpers.js');
const { AceDataSeedanceApi } = require('../dist/credentials/AceDataSeedanceApi.credentials.js');

function context(
	parameters,
	responses,
	{ count = 1, continueOnFail = false, typeVersion = 1 } = {},
) {
	const calls = [];
	let next = 0;
	return {
		calls,
		getInputData: () => Array.from({ length: count }, () => ({ json: {} })),
		getNode: () => ({
			name: 'Test Seedance',
			type: '@acedatacloud/n8n-nodes-seedance.seedance',
			typeVersion,
			position: [0, 0],
			parameters: {},
		}),
		getNodeParameter: (name, index, fallback) => {
			const p = Array.isArray(parameters) ? parameters[index] : parameters;
			return name in p ? p[name] : fallback;
		},
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequestWithAuthentication: async (credential, request) => {
				calls.push({ credential, ...request });
				const response = responses[next++];
				if (response instanceof Error) throw response;
				return response;
			},
			returnJsonArray: (data) => data.map((json) => ({ json })),
			constructExecutionMetaData: (data, meta) =>
				data.map((item) => ({ ...item, pairedItem: meta.itemData })),
		},
	};
}

const create = {
	resource: 'video',
	operation: 'create',
	prompt: 'A quiet morning by the sea',
	model: 'doubao-seedance-2-0-260128',
	simplify: true,
};

test('create submits once asynchronously and preserves the selected model', async () => {
	const ctx = context(create, [{ success: true, task_id: 'task-1', trace_id: 'trace-1' }]);
	const [items] = await new Seedance().execute.call(ctx);
	assert.equal(ctx.calls.length, 1);
	assert.equal(ctx.calls[0].body.async, true);
	assert.equal(ctx.calls[0].body.model, create.model);
	assert.equal(ctx.calls[0].url, 'https://api.acedata.cloud/seedance/videos');
	assert.equal(ctx.calls[0].credential, 'aceDataSeedanceApi');
	assert.deepEqual(items[0].json, {
		taskId: 'task-1',
		status: 'submitted',
		finished: false,
		successful: null,
		traceId: 'trace-1',
	});
	assert.deepEqual(items[0].pairedItem, { item: 0 });
});

test('version 1 and 1.1 serialize the same selected generation settings', async () => {
	const settings = {
		model: 'doubao-seedance-2-0-fast-260128',
		duration: 9,
		resolution: '720p',
		ratio: '9:16',
	};
	const input = { ...create, inputMode: 'image', imageUrl: 'https://example.test/first.png' };
	const frame = { lastFrameUrl: 'https://example.test/last.png', generateAudio: false };
	const legacy = context({ ...input, ...settings, options: frame }, [{ task_id: 'task-1' }]);
	const current = context(
		{ ...input, options: { ...settings, ...frame } },
		[{ task_id: 'task-1' }],
		{ typeVersion: 1.1 },
	);
	const node = new Seedance();
	const [legacyItems] = await node.execute.call(legacy);
	const [currentItems] = await node.execute.call(current);
	assert.equal(current.calls.length, 1);
	assert.deepEqual(current.calls, legacy.calls);
	assert.deepEqual(currentItems, legacyItems);
	assert.equal(currentItems[0].json.taskId, 'task-1');
});

test('version 1.1 with empty Options preserves the configured defaults', async () => {
	const ctx = context(
		{ resource: 'video', operation: 'create', prompt: create.prompt },
		[{ task_id: 'task-1' }],
		{ typeVersion: 1.1 },
	);
	await new Seedance().execute.call(ctx);
	assert.deepEqual(ctx.calls[0].body, {
		model: create.model,
		content: [{ type: 'text', text: create.prompt }],
		async: true,
		duration: 5,
		resolution: '720p',
		ratio: '16:9',
	});
});

test('query preserves pending, success and terminal failure independently', async () => {
	for (const [response, status, finished, successful] of [
		[{ id: 'task-1', response: null }, 'processing', false, null],
		[
			{
				id: 'task-1',
				finished_at: 1700000000,
				response: {
					success: true,
					data: { content: { video_url: 'https://example.com/video.mp4' } },
				},
			},
			'succeeded',
			true,
			true,
		],
		[
			{
				id: 'task-1',
				response: { success: false, error: { code: 'content_moderation', message: 'Rejected' } },
			},
			'failed',
			true,
			false,
		],
	]) {
		const ctx = context({ resource: 'task', operation: 'get', taskId: 'task-1', simplify: true }, [
			response,
		]);
		const [items] = await new Seedance().execute.call(ctx);
		assert.equal(ctx.calls.length, 1);
		assert.deepEqual(ctx.calls[0].body, { action: 'retrieve', id: 'task-1' });
		assert.equal(items[0].json.status, status);
		assert.equal(items[0].json.finished, finished);
		assert.equal(items[0].json.successful, successful);
		if (successful)
			assert.deepEqual(items[0].json.data, {
				content: { video_url: 'https://example.com/video.mp4' },
			});
	}
});

test('unfinished previews stay processing and are not exposed as final data', async () => {
	const preview = {
		id: 'task-1',
		finished_at: null,
		response: {
			success: true,
			data: { status: 'running', content: { video_url: 'https://example.com/preview.mp4' } },
		},
	};
	const ctx = context({ resource: 'task', operation: 'get', taskId: 'task-1' }, [preview]);
	const [items] = await new Seedance().execute.call(ctx);
	assert.equal(items[0].json.status, 'processing');
	assert.equal(items[0].json.finished, false);
	assert.equal(items[0].json.successful, null);
	assert.equal(items[0].json.data, null);
});

test('a completed response without a video is not reported as success', () => {
	const result = taskResult({
		id: 'task-1',
		finished_at: 1700000000,
		response: { success: true, data: { status: 'succeeded' } },
	});
	assert.equal(result.status, 'failed');
	assert.equal(result.finished, true);
	assert.equal(result.successful, false);
	assert.match(result.error.message, /video/i);
	assert.equal(
		taskResult({
			id: 'task-1',
			finished_at: 1700000000,
			response: { success: true, data: { content: { video_url: 'https://' } } },
		}).status,
		'failed',
	);
});

test('a running status or invalid completion time cannot publish a preview', () => {
	const data = { status: 'running', video_url: 'https://example.com/preview.mp4' };
	for (const finished_at of [null, 'invalid', 1700000000]) {
		const result = taskResult({ id: 'task-1', finished_at, response: { success: true, data } });
		assert.equal(result.status, 'processing');
		assert.equal(result.data, null);
	}
	const running = taskResult({
		id: 'task-1',
		response: { success: false, data: { status: 'running' } },
	});
	assert.equal(running.status, 'processing');
	assert.equal(running.finished, false);
	assert.equal(
		taskResult({
			id: 'task-1',
			response: { success: false, error: { message: 'Rejected' }, data: { status: 'running' } },
		}).status,
		'failed',
	);
});

test('query rejects a different original task ID', async () => {
	const ctx = context({ resource: 'task', operation: 'get', taskId: 'task-1' }, [
		{ id: 'other-task', finished_at: 1700000000, response: { success: true } },
	]);
	await assert.rejects(new Seedance().execute.call(ctx), /different task ID/i);
	assert.equal(ctx.calls.length, 1);
});

test('single and batch queries reject mismatched result IDs', async () => {
	const single = context({ resource: 'task', operation: 'get', taskId: 'task-1' }, [
		{ id: 'task-1', response: { task_id: 'other-task' } },
	]);
	await assert.rejects(new Seedance().execute.call(single), /different task ID/i);
	const batch = context({ resource: 'task', operation: 'getMany', taskIds: 'one,two' }, [
		{ items: [{ id: 'one' }, { id: 'other-task' }] },
	]);
	await assert.rejects(new Seedance().execute.call(batch), /different task ID/i);
	const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
	const sameUuid = context({ resource: 'task', operation: 'get', taskId: id }, [
		{ id: id.toUpperCase(), response: { task_id: id } },
	]);
	assert.equal((await new Seedance().execute.call(sameUuid))[0][0].json.status, 'processing');
});

test('top-level success alone is not proof that a task completed', () => {
	assert.equal(taskResult({ id: 'task-1', success: true }).finished, false);
	assert.equal(
		taskResult({ id: 'task-1', state: 'succeeded', response: { success: false } }).status,
		'failed',
	);
});

test('batch query returns paired items and handles an empty result', async () => {
	const ctx = context(
		{ resource: 'task', operation: 'getMany', taskIds: 'one, two', simplify: true },
		[
			{
				items: [
					{ id: 'one' },
					{
						id: 'two',
						finished_at: 1700000000,
						response: {
							success: true,
							data: { content: { video_url: 'https://example.com/video.mp4' } },
						},
					},
				],
				count: 2,
			},
		],
	);
	const [items] = await new Seedance().execute.call(ctx);
	assert.deepEqual(ctx.calls[0].body, { action: 'retrieve_batch', ids: ['one', 'two'] });
	assert.equal(items.length, 2);
	assert.deepEqual(items[1].pairedItem, { item: 0 });
	const empty = context({ resource: 'task', operation: 'getMany', taskIds: 'missing' }, [
		{ items: [], count: 0 },
	]);
	assert.deepEqual(await new Seedance().execute.call(empty), [[]]);
});

test('missing task and malformed submission fail clearly', async () => {
	await assert.rejects(
		new Seedance().execute.call(
			context({ resource: 'task', operation: 'get', taskId: 'missing' }, [{}]),
		),
		/not found/i,
	);
	await assert.rejects(
		new Seedance().execute.call(context(create, [{ success: true }])),
		/task ID/i,
	);
});

test('inputs stay linked and continue-on-fail does not retry a paid submission', async () => {
	const ctx = context([create, create], [new Error('429 Too Many Requests'), { task_id: 'two' }], {
		count: 2,
		continueOnFail: true,
	});
	const [items] = await new Seedance().execute.call(ctx);
	assert.equal(ctx.calls.length, 2);
	assert.match(items[0].json.error, /429/);
	assert.equal(items[1].json.taskId, 'two');
	assert.deepEqual(items[1].pairedItem, { item: 1 });
});

test('missing required input fails before calling the API', async () => {
	const ctx = context({ ...create, prompt: ' ' }, []);
	await assert.rejects(new Seedance().execute.call(ctx), /Prompt is required/);
	assert.equal(ctx.calls.length, 0);
});

test('raw output preserves the service response', async () => {
	const response = {
		id: 'task-1',
		response: { success: true, data: { content: { video_url: 'https://example.com/video.mp4' } } },
		elapsed: 9,
	};
	const ctx = context({ resource: 'task', operation: 'get', taskId: 'task-1', simplify: false }, [
		response,
	]);
	assert.deepEqual((await new Seedance().execute.call(ctx))[0][0].json, response);
});

test('credential uses password storage, Bearer auth and a query-only test', () => {
	const credential = new AceDataSeedanceApi();
	assert.equal(credential.properties[0].typeOptions.password, true);
	assert.match(credential.authenticate.properties.headers.Authorization, /Bearer/);
	assert.equal(credential.test.request.url, '/seedance/tasks');
	assert.deepEqual(credential.test.request.body, { action: 'retrieve_batch', ids: [] });
});
test('image-to-video uses the documented first and last frame structure', async () => {
	const ctx = context(
		{
			...create,
			inputMode: 'image',
			imageUrl: 'https://example.com/first.png',
			options: { lastFrameUrl: 'https://example.com/last.png', generateAudio: false },
		},
		[{ task_id: 'image-1' }],
	);
	await new Seedance().execute.call(ctx);
	assert.deepEqual(ctx.calls[0].body.content, [
		{ type: 'text', text: create.prompt },
		{ type: 'image_url', role: 'first_frame', image_url: { url: 'https://example.com/first.png' } },
		{ type: 'image_url', role: 'last_frame', image_url: { url: 'https://example.com/last.png' } },
	]);
	assert.equal(ctx.calls[0].body.generate_audio, false);
});

test('invalid image URL and duration fail before submitting', async () => {
	for (const parameters of [
		{ ...create, inputMode: 'image', imageUrl: 'file:///tmp/image.png' },
		{ ...create, duration: 0 },
	]) {
		const ctx = context(parameters, []);
		await assert.rejects(new Seedance().execute.call(ctx));
		assert.equal(ctx.calls.length, 0);
	}
});

test('2.0 multimodal references preserve order and serialize equally for old and new nodes', async () => {
	const referenceMedia = {
		items: [
			{ kind: 'image', url: 'https://example.com/person.png' },
			{ kind: 'audio', url: 'https://example.com/voice.mp3' },
			{ kind: 'video', url: 'https://example.com/motion.mp4' },
		],
	};
	const legacy = context({ ...create, inputMode: 'reference', referenceMedia }, [
		{ task_id: 'one' },
	]);
	const current = context(
		{
			resource: 'video',
			operation: 'create',
			prompt: create.prompt,
			inputMode: 'reference',
			referenceMedia,
			options: { model: create.model },
		},
		[{ task_id: 'one' }],
		{ typeVersion: 1.1 },
	);
	await new Seedance().execute.call(legacy);
	await new Seedance().execute.call(current);
	assert.deepEqual(current.calls, legacy.calls);
	assert.deepEqual(current.calls[0].body.content, [
		{ type: 'text', text: create.prompt },
		{
			type: 'image_url',
			role: 'reference_image',
			image_url: { url: 'https://example.com/person.png' },
		},
		{
			type: 'audio_url',
			role: 'reference_audio',
			audio_url: { url: 'https://example.com/voice.mp3' },
		},
		{
			type: 'video_url',
			role: 'reference_video',
			video_url: { url: 'https://example.com/motion.mp4' },
		},
	]);
});

test('2.5 supports audio-only reference, video edit and extension', async () => {
	const base = {
		resource: 'video',
		operation: 'create',
		prompt: 'A scene',
		inputMode: 'reference',
	};
	for (const [kind, taskType, duration, ratio] of [
		['audio', 'reference', 30, '16:9'],
		['video', 'edit', -1, 'adaptive'],
		['video', 'extend', 30, 'adaptive'],
	]) {
		const ctx = context(
			{
				...base,
				referenceMedia: {
					items: [{ kind, url: `https://example.com/ref.${kind === 'audio' ? 'mp3' : 'mp4'}` }],
				},
				options: {
					model: 'doubao-seedance-2-5-260628',
					referenceTaskType: taskType,
					duration,
					ratio,
					outputFormat: 'mov',
				},
			},
			[{ task_id: 'one' }],
			{ typeVersion: 1.1 },
		);
		await new Seedance().execute.call(ctx);
		assert.equal(ctx.calls.length, 1);
		assert.equal(ctx.calls[0].body.omni_reference_task_type, taskType);
		assert.equal(ctx.calls[0].body.duration, duration);
		assert.equal(ctx.calls[0].body.ratio, ratio);
		assert.equal(ctx.calls[0].body.output_format, 'mov');
		assert.equal(ctx.calls[0].body.content[1].role, `reference_${kind}`);
	}
});

test('invalid multimodal combinations fail before submission', async () => {
	const base = {
		resource: 'video',
		operation: 'create',
		prompt: 'A scene',
		inputMode: 'reference',
	};
	const item = (kind, url = 'https://example.com/ref') => ({ kind, url });
	for (const [model, items, options] of [
		['doubao-seedance-1-5-pro-251215', [item('image')], {}],
		['doubao-seedance-2-0-260128', [item('audio')], {}],
		['doubao-seedance-2-0-260128', Array.from({ length: 10 }, () => item('image')), {}],
		[
			'doubao-seedance-2-0-260128',
			[item('image'), ...Array.from({ length: 4 }, () => item('audio'))],
			{},
		],
		['doubao-seedance-2-5-260628', Array.from({ length: 31 }, () => item('image')), {}],
		['doubao-seedance-2-5-260628', [item('audio', 'file:///tmp/x')], {}],
		['doubao-seedance-2-5-260628', [item('video', 'https://user:password@example.com/ref')], {}],
		[
			'doubao-seedance-2-5-260628',
			[item('video')],
			{ referenceTaskType: 'edit', ratio: '16:9', duration: -1 },
		],
		[
			'doubao-seedance-2-5-260628',
			[item('video')],
			{ referenceTaskType: 'edit', ratio: 'adaptive', duration: 5 },
		],
		[
			'doubao-seedance-2-5-260628',
			[item('image')],
			{ referenceTaskType: 'extend', ratio: 'adaptive' },
		],
		['doubao-seedance-2-0-260128', [item('image')], { referenceTaskType: 'reference' }],
	]) {
		const ctx = context(
			{ ...base, referenceMedia: { items }, options: { model, ...options } },
			[],
			{ typeVersion: 1.1 },
		);
		await assert.rejects(new Seedance().execute.call(ctx));
		assert.equal(ctx.calls.length, 0);
	}
});

test('Seedance 2.5 frame generation uses an adaptive aspect ratio', async () => {
	const base = {
		...create,
		model: 'doubao-seedance-2-5-260628',
		inputMode: 'image',
		imageUrl: 'https://example.com/first.png',
	};
	const invalid = context(base, []);
	await assert.rejects(new Seedance().execute.call(invalid), /frames require adaptive/);
	assert.equal(invalid.calls.length, 0);
	const valid = context({ ...base, ratio: 'adaptive' }, [{ task_id: 'one' }]);
	await new Seedance().execute.call(valid);
	assert.equal(valid.calls[0].body.ratio, 'adaptive');
	assert.equal(valid.calls[0].body.content[1].role, 'first_frame');
});

test('model-specific duration and resolution bounds are enforced', async () => {
	for (const [model, duration, resolution] of [
		['doubao-seedance-1-0-pro-250528', 2, '720p'],
		['doubao-seedance-1-5-pro-251215', -1, '720p'],
		['doubao-seedance-2-0-260128', 15, '4k'],
		['doubao-seedance-2-5-260628', 30, '1080p'],
	]) {
		const ctx = context(
			{
				resource: 'video',
				operation: 'create',
				prompt: 'A scene',
				options: { model, duration, resolution },
			},
			[{ task_id: 'one' }],
			{ typeVersion: 1.1 },
		);
		await new Seedance().execute.call(ctx);
		assert.equal(ctx.calls.length, 1);
	}
	for (const [model, duration, resolution] of [
		['doubao-seedance-1-0-pro-250528', -1, '720p'],
		['doubao-seedance-1-5-pro-251215', 13, '720p'],
		['doubao-seedance-2-0-fast-260128', 5, '1080p'],
		['doubao-seedance-2-5-260628', 31, '720p'],
		['doubao-seedance-2-5-260628', 5, '4k'],
	]) {
		const ctx = context(
			{
				resource: 'video',
				operation: 'create',
				prompt: 'A scene',
				options: { model, duration, resolution },
			},
			[],
			{ typeVersion: 1.1 },
		);
		await assert.rejects(new Seedance().execute.call(ctx));
		assert.equal(ctx.calls.length, 0);
	}
});

test('n8n resolves the active media fields and Seedance 2.5 options for both workflow versions', () => {
	const { NodeHelpers } = require('n8n-workflow');
	const description = new Seedance().description;
	const referenceMedia = { items: [{ kind: 'video', url: 'https://example.com/ref.mp4' }] };
	const lastFrameUrl = 'https://example.com/last.png';
	for (const version of [1, 1.1]) {
		const resolve = (model, inputMode) => {
			const parameters = {
				...create,
				inputMode,
				imageUrl: 'https://example.com/first.png',
				referenceMedia,
				options: { lastFrameUrl, referenceTaskType: 'edit', outputFormat: 'mov' },
			};
			if (version === 1) parameters.model = model;
			else parameters.options.model = model;
			return NodeHelpers.getNodeParameters(
				description.properties,
				parameters,
				true,
				false,
				{ typeVersion: version },
				description,
			);
		};
		const edit = resolve('doubao-seedance-2-5-260628', 'reference');
		assert.deepEqual(edit.referenceMedia, referenceMedia);
		assert.equal(edit.imageUrl, undefined);
		assert.equal(edit.options.lastFrameUrl, undefined);
		assert.equal(edit.options.referenceTaskType, 'edit');
		assert.equal(edit.options.outputFormat, 'mov');
		const frame = resolve('doubao-seedance-2-5-260628', 'image');
		assert.equal(frame.options.lastFrameUrl, lastFrameUrl);
		assert.equal(frame.options.referenceTaskType, undefined);
		assert.equal(frame.options.outputFormat, 'mov');
		assert.equal(frame.referenceMedia, undefined);
		const earlierModel = resolve(create.model, 'reference');
		assert.equal(earlierModel.options.lastFrameUrl, undefined);
		assert.equal(earlierModel.options.referenceTaskType, undefined);
		assert.equal(earlierModel.options.outputFormat, undefined);
	}
});

test('the example polling loop cannot reach Create again', () => {
	const workflow = require('../examples/generate-and-wait.json');
	const queue = ['Get Task'];
	const visited = new Set();
	while (queue.length) {
		const name = queue.shift();
		if (visited.has(name)) continue;
		visited.add(name);
		for (const branch of workflow.connections[name]?.main ?? [])
			for (const edge of branch) queue.push(edge.node);
	}
	assert.equal(visited.has('Create'), false);
	assert.equal(visited.has('Wait 15 Seconds'), true);
	assert.equal(visited.has('Stop Waiting'), true);
	assert.equal(visited.has('Generation Failed'), true);
	assert.equal(workflow.nodes.find((node) => node.name === 'Create').retryOnFail, false);
	assert.equal(JSON.stringify(workflow).includes('apiToken'), false);
});
