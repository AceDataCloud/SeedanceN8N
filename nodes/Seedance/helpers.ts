import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import type { IDataObject, IExecuteFunctions, INodeExecutionData, JsonObject } from 'n8n-workflow';

export function requiredText(value: unknown, name: string): string {
	if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`);
	return value.trim();
}

export function object(value: unknown): IDataObject {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
		? (value as IDataObject)
		: {};
}

export function referenceContent(
	node: ReturnType<IExecuteFunctions['getNode']>,
	value: unknown,
	isSeedance25: boolean,
): IDataObject[] {
	const items = object(value).items;
	if (!Array.isArray(items) || items.length === 0) {
		throw new NodeOperationError(node, 'Add at least one reference image, audio, or video');
	}

	const limits = isSeedance25
		? { image: 30, audio: 10, video: 10 }
		: { image: 9, audio: 3, video: 3 };
	if (items.length > limits.image + limits.audio + limits.video) {
		throw new NodeOperationError(node, 'Reference count exceeds the selected model limit');
	}
	const counts = { image: 0, audio: 0, video: 0 };
	const references = items.map((item) => {
		const { kind, url: inputUrl } = object(item);
		if (kind !== 'image' && kind !== 'audio' && kind !== 'video') {
			throw new NodeOperationError(node, 'Select a supported reference type');
		}
		const url = requiredText(inputUrl, 'Reference URL');
		const message = 'Reference URL must be a public HTTP or HTTPS URL without credentials';
		if (!/^https?:\/\//i.test(url)) throw new NodeOperationError(node, message);
		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			throw new NodeOperationError(node, message);
		}
		if (parsed.username || parsed.password) throw new NodeOperationError(node, message);
		counts[kind] += 1;
		if (counts[kind] > limits[kind]) {
			throw new NodeOperationError(
				node,
				`The selected model accepts at most ${limits[kind]} ${kind} references`,
			);
		}
		const type = `${kind}_url`;
		return { type, role: `reference_${kind}`, [type]: { url } };
	});
	if (!isSeedance25 && counts.audio && !counts.image && !counts.video) {
		throw new NodeOperationError(
			node,
			'Seedance 2.0 audio reference also requires an image or video',
		);
	}
	return references;
}

export function sameTaskId(left: string, right: string): boolean {
	const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
	return uuid.test(left) && uuid.test(right)
		? left.toLowerCase() === right.toLowerCase()
		: left === right;
}

function hasVideo(value: unknown): boolean {
	if (Array.isArray(value)) return value.some(hasVideo);
	if (value === null || typeof value !== 'object') return false;
	const item = object(value);
	if (
		['video_url', 'file_url', 'url'].some((key) => {
			if (typeof item[key] !== 'string') return false;
			try {
				const url = new URL(item[key] as string);
				return (url.protocol === 'https:' || url.protocol === 'http:') && Boolean(url.hostname);
			} catch {
				return false;
			}
		})
	)
		return true;
	return ['content', 'output', 'videos', 'data'].some((key) => hasVideo(item[key]));
}

export function taskResult(record: IDataObject): IDataObject {
	const response = object(record.response);
	const data = object(response.data);
	const states = [
		record.state,
		record.status,
		response.state,
		response.status,
		data.state,
		data.status,
	]
		.filter((state): state is string => typeof state === 'string' && state.length > 0)
		.map((state) => state.toLowerCase());
	const completedStates = ['succeeded', 'success', 'completed', 'complete', 'finished'];
	const active = states.some((state) =>
		['pending', 'running', 'processing', 'queued', 'in_progress'].includes(state),
	);
	const error = response.error ?? record.error;
	const hasError =
		error !== null && typeof error === 'object' ? Object.keys(error).length > 0 : Boolean(error);
	const failed =
		(!active && (response.success === false || record.success === false)) ||
		hasError ||
		states.some((state) =>
			['failed', 'error', 'cancelled', 'canceled', 'rejected'].includes(state),
		);
	const hasFinishedAt =
		typeof record.finished_at === 'number' && Number.isFinite(record.finished_at);
	const successSignal =
		response.success === true || states.some((state) => completedStates.includes(state));
	const terminal =
		hasFinishedAt &&
		!failed &&
		successSignal &&
		states.every((state) => completedStates.includes(state));
	const missingVideo = terminal && !hasVideo(response.data);
	const complete = terminal && !missingVideo;
	return {
		taskId: record.id ?? record.task_id ?? '',
		status: failed || missingVideo ? 'failed' : complete ? 'succeeded' : 'processing',
		finished: failed || missingVideo || complete,
		successful: failed || missingVideo ? false : complete ? true : null,
		data: complete ? (response.data ?? null) : null,
		error: missingVideo
			? { message: 'The completed task did not return a video URL.' }
			: (response.error ?? record.error ?? null),
		traceId: record.trace_id ?? response.trace_id ?? null,
	};
}

export function submissionResult(response: IDataObject): IDataObject {
	if (typeof response.task_id !== 'string' || !response.task_id)
		throw new Error('The service did not return a task ID');
	return {
		taskId: response.task_id,
		status: 'submitted',
		finished: false,
		successful: null,
		traceId: response.trace_id ?? null,
	};
}

export async function request(
	context: IExecuteFunctions,
	credential: string,
	endpoint: string,
	body: IDataObject,
): Promise<IDataObject> {
	let result: unknown;
	try {
		result = await context.helpers.httpRequestWithAuthentication.call(context, credential, {
			method: 'POST',
			url: `https://api.acedata.cloud${endpoint}`,
			body,
			json: true,
			timeout: 60000,
		});
	} catch (error) {
		throw new NodeApiError(context.getNode(), error as JsonObject);
	}
	const data = object(result);
	if (data.success === false || data.error) {
		const error = object(data.error);
		throw new NodeApiError(context.getNode(), {
			message: String(error.message ?? 'The service rejected this request'),
			code: error.code,
		} as JsonObject);
	}
	return data;
}

export function output(
	context: IExecuteFunctions,
	data: IDataObject[],
	index: number,
): INodeExecutionData[] {
	return context.helpers.constructExecutionMetaData(context.helpers.returnJsonArray(data), {
		itemData: { item: index },
	});
}

export function failure(
	context: IExecuteFunctions,
	error: unknown,
	index: number,
): INodeExecutionData {
	const message = error instanceof Error ? error.message : String(error);
	if (context.continueOnFail()) return { json: { error: message }, pairedItem: { item: index } };
	if (error instanceof NodeApiError || error instanceof NodeOperationError) throw error;
	throw new NodeOperationError(context.getNode(), message, { itemIndex: index });
}
