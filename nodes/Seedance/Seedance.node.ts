import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import {
	failure,
	object,
	output,
	referenceContent,
	request,
	requiredText,
	sameTaskId,
	submissionResult,
	taskResult,
} from './helpers';
import {
	properties,
	SEEDANCE_20_STANDARD_MODEL,
	SEEDANCE_25_MODEL,
	SEEDANCE_OPTIONS_VERSION,
	videoDefaults,
} from './properties';

export class Seedance implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Seedance',
		name: 'seedance',
		icon: { light: 'file:icon.png', dark: 'file:icon.dark.png' },
		group: ['transform'],
		version: [1, SEEDANCE_OPTIONS_VERSION],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Create Seedance videos from text, frames, or multimodal references and retrieve the same task through Ace Data Cloud',
		defaults: { name: 'Seedance' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'aceDataSeedanceApi', required: true }],
		codex: {
			alias: ['seedance', 'seedance video', 'image to video', 'video reference'],
			categories: ['Marketing & Content'],
			resources: {
				primaryDocumentation: [
					{
						url: 'https://github.com/AceDataCloud/SeedanceN8N#use-the-node',
					},
				],
				credentialDocumentation: [
					{
						url: 'https://github.com/AceDataCloud/SeedanceN8N#credentials',
					},
				],
			},
		},
		properties,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const result: INodeExecutionData[] = [];
		for (let index = 0; index < items.length; index++) {
			try {
				const resource = this.getNodeParameter('resource', index) as string;
				const operation = this.getNodeParameter('operation', index) as string;
				const simplify = this.getNodeParameter('simplify', index, true) as boolean;
				if (resource === 'task') {
					let body: IDataObject;
					let requestedIds: string[];
					if (operation === 'get') {
						const id = requiredText(this.getNodeParameter('taskId', index), 'Task ID');
						requestedIds = [id];
						body = {
							action: 'retrieve',
							id,
						};
					} else if (operation === 'getMany') {
						const ids = requiredText(this.getNodeParameter('taskIds', index), 'Task IDs')
							.split(',')
							.map((id) => id.trim())
							.filter(Boolean);
						if (!ids.length || ids.length > 50)
							throw new NodeOperationError(this.getNode(), 'Provide between 1 and 50 task IDs');
						requestedIds = ids;
						body = { action: 'retrieve_batch', ids };
					} else {
						throw new NodeOperationError(this.getNode(), 'Select a supported task operation');
					}
					const response = await request(this, 'aceDataSeedanceApi', '/seedance/tasks', body);
					const records = operation === 'getMany' ? response.items : [response];
					if (!Array.isArray(records))
						throw new NodeOperationError(
							this.getNode(),
							'The service returned an unexpected task list',
						);
					const valid = records.map((record) => object(record));
					if (
						valid.some(
							(record) =>
								typeof (record.id ?? record.task_id) !== 'string' || !(record.id ?? record.task_id),
						)
					)
						throw new NodeOperationError(
							this.getNode(),
							'The task was not found. Check the task ID and service credential',
						);
					for (const record of valid) {
						const id = (record.id ?? record.task_id) as string;
						const resultId = object(record.response).task_id;
						if (
							!requestedIds.some((requested) => sameTaskId(requested, id)) ||
							(resultId != null && (typeof resultId !== 'string' || !sameTaskId(id, resultId)))
						)
							throw new NodeOperationError(
								this.getNode(),
								'The service returned a different task ID',
							);
					}
					result.push(
						...output(
							this,
							valid.map((record) => (simplify ? taskResult(record) : record)),
							index,
						),
					);
				} else {
					if (resource !== 'video' || operation !== 'create')
						throw new NodeOperationError(this.getNode(), 'Select a supported operation');
					const prompt = requiredText(this.getNodeParameter('prompt', index), 'Prompt');
					const options = object(this.getNodeParameter('options', index, {}));
					const mode = this.getNodeParameter('inputMode', index, 'text') as string;
					const usesOptions = this.getNode().typeVersion >= SEEDANCE_OPTIONS_VERSION;
					const model = usesOptions
						? (options.model ?? videoDefaults.model)
						: this.getNodeParameter('model', index);
					const is10 = typeof model === 'string' && model.startsWith('doubao-seedance-1-0-');
					const is15 = model === 'doubao-seedance-1-5-pro-251215';
					const is20 = typeof model === 'string' && model.startsWith('doubao-seedance-2-0-');
					const is25 = model === SEEDANCE_25_MODEL;
					const content: IDataObject[] = [{ type: 'text', text: prompt }];
					if (mode === 'image') {
						const imageUrl = requiredText(
							this.getNodeParameter('imageUrl', index),
							'First Frame URL',
						);
						if (!/^https?:\/\//i.test(imageUrl))
							throw new NodeOperationError(
								this.getNode(),
								'First Frame URL must use HTTP or HTTPS',
							);
						content.push({ type: 'image_url', role: 'first_frame', image_url: { url: imageUrl } });
						if (typeof options.lastFrameUrl === 'string' && options.lastFrameUrl.trim()) {
							const url = options.lastFrameUrl.trim();
							if (!/^https?:\/\//i.test(url))
								throw new NodeOperationError(
									this.getNode(),
									'Last Frame URL must use HTTP or HTTPS',
								);
							content.push({ type: 'image_url', role: 'last_frame', image_url: { url } });
						}
					} else if (mode === 'reference') {
						if (!is20 && !is25)
							throw new NodeOperationError(
								this.getNode(),
								'Multimodal references require a Seedance 2.0 or 2.5 model',
							);
						content.push(
							...referenceContent(
								this.getNode(),
								this.getNodeParameter('referenceMedia', index, {}),
								is25,
							),
						);
					} else if (mode !== 'text') {
						throw new NodeOperationError(this.getNode(), 'Select a supported input mode');
					}
					const body: IDataObject = {
						model,
						content,
						async: true,
						duration: usesOptions
							? (options.duration ?? videoDefaults.duration)
							: this.getNodeParameter('duration', index, videoDefaults.duration),
						resolution: usesOptions
							? (options.resolution ?? videoDefaults.resolution)
							: this.getNodeParameter('resolution', index, videoDefaults.resolution),
						ratio: usesOptions
							? (options.ratio ?? videoDefaults.ratio)
							: this.getNodeParameter('ratio', index, videoDefaults.ratio),
					};
					const minimum = is10 ? 2 : 4;
					const maximum = is25 ? 30 : is10 || is15 ? 12 : 15;
					if (
						typeof body.duration !== 'number' ||
						!Number.isInteger(body.duration) ||
						((body.duration !== -1 || is10) && (body.duration < minimum || body.duration > maximum))
					)
						throw new NodeOperationError(
							this.getNode(),
							`Duration must be a whole number from ${minimum} to ${maximum}${is10 ? '' : ' or -1'}`,
						);
					if (
						model !== SEEDANCE_20_STANDARD_MODEL &&
						(body.resolution === '4k' || (is20 && body.resolution === '1080p'))
					) {
						throw new NodeOperationError(
							this.getNode(),
							'Resolution is not supported by the selected model',
						);
					}
					if (is25 && mode === 'image' && body.ratio !== 'adaptive') {
						throw new NodeOperationError(
							this.getNode(),
							'Seedance 2.5 first and last frames require adaptive aspect ratio',
						);
					}
					if (options.referenceTaskType !== undefined) {
						const taskType = options.referenceTaskType;
						if (
							!is25 ||
							mode !== 'reference' ||
							!['auto', 'reference', 'edit', 'extend'].includes(String(taskType))
						)
							throw new NodeOperationError(
								this.getNode(),
								'Reference Task Type requires Seedance 2.5 multimodal reference mode',
							);
						if (
							(taskType === 'edit' || taskType === 'extend') &&
							(body.ratio !== 'adaptive' || !content.some((item) => item.type === 'video_url'))
						) {
							throw new NodeOperationError(
								this.getNode(),
								'Edit and extend require a reference video and adaptive aspect ratio',
							);
						}
						if (taskType === 'edit' && body.duration !== -1)
							throw new NodeOperationError(this.getNode(), 'Edit requires duration -1');
						body.omni_reference_task_type = taskType;
					}
					if (options.outputFormat !== undefined) {
						if (!is25 || !['mp4', 'mov'].includes(String(options.outputFormat)))
							throw new NodeOperationError(
								this.getNode(),
								'Output Format is supported only by Seedance 2.5',
							);
						body.output_format = options.outputFormat;
					}
					if (typeof options.generateAudio === 'boolean')
						body.generate_audio = options.generateAudio;
					if (typeof options.returnLastFrame === 'boolean')
						body.return_last_frame = options.returnLastFrame;
					const response = await request(this, 'aceDataSeedanceApi', '/seedance/videos', body);
					const normalized = submissionResult(response);
					result.push(...output(this, [simplify ? normalized : response], index));
				}
			} catch (error) {
				result.push(failure(this, error, index));
			}
		}
		return [result];
	}
}
