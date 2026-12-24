// Each file retains its own draft when the shared Monaco editor switches files.
export class ReadmeDocument {
	constructor(name, text = "") {
		this.name = name;
		this.text = text;
		this.savedText = text;
		this.savedName = name;
	}

	get dirty() {
		return this.name !== this.savedName || this.text !== this.savedText;
	}

	async save(project) {
		const { name, text } = this;
		await project.writeProjectText(name, text);
		this.savedName = name;
		this.savedText = text;
	}
}
