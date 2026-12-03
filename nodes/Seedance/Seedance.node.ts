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
	request,
	requiredText,
	sameTaskId,
	submissionResult,
	taskResult,
} from './helpers';
import { properties, SEEDANCE_OPTIONS_VERSION, videoDefaults } from './properties';

export class Seedance implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Seedance',
		name: 'seedance',
		icon: { light: 'file:icon.png', dark: 'file:icon.dark.png' },
		group: ['transform'],
		version: [1, SEEDANCE_OPTIONS_VERSION],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Create Seedance videos from text or frames and retrieve the same task through Ace Data Cloud',
		defaults: { name: 'Seedance' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'aceDataSeedanceApi', required: true }],
		codex: {
			alias: ['seedance', 'seedance video', 'image to video'],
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
					} else if (mode !== 'text') {
						throw new NodeOperationError(this.getNode(), 'Select a supported input mode');
					}
					const usesOptions = this.getNode().typeVersion >= SEEDANCE_OPTIONS_VERSION;
					const body: IDataObject = {
						model: usesOptions
							? (options.model ?? videoDefaults.model)
							: this.getNodeParameter('model', index),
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
					if (
						typeof body.duration !== 'number' ||
						!Number.isInteger(body.duration) ||
						body.duration < 4 ||
						body.duration > 15
					)
						throw new NodeOperationError(
							this.getNode(),
							'Duration must be a whole number between 4 and 15 seconds',
						);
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
