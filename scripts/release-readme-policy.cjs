function versionAtLeast(version, target) {
	const parts = version.split('.').map(Number);
	const index = parts.findIndex((part, i) => part !== target[i]);
	return index < 0 || parts[index] > target[index];
}

function expectedKeyGuide(version) {
	if (versionAtLeast(version, [0, 1, 7])) return ['General application', 'Create API Key'];
	if (versionAtLeast(version, [0, 1, 6])) return ['General application'];
	return ['Initialize General Application'];
}

module.exports = { expectedKeyGuide, versionAtLeast };
