// The artist is shared across difficulties. Titles and media paths belong to
// each chart, with the active chart's media mirrored in the runtime state.

export const withProjectState = Base =>
	class extends Base {
		projectSnapshot() {
			this.syncActiveDifficultyState();
			return {
				name: this.projectName || this.model.metadata.title,
				activeChart: this.activeDifficultyId,
				charts: this.difficulties.map(entry => ({ id: entry.id, file: entry.file, model: entry.model })),
			};
		}

		syncProjectSharedFields() {
			for (const entry of this.difficulties) {
				entry.model.metadata.artist = this.projectArtist;
			}
			this.model.metadata.artist = this.projectArtist;
			this.model.music = this.projectMusic;
			this.model.image = this.projectImage;
		}

		// Undoing inside one difficulty must not resurrect a stale project artist in another,
		// so the shared fields are rewritten through every recorded history state too.
		syncProjectHistorySharedFields(options = {}) {
			const excludeDifficultyId = options.excludeDifficultyId ?? null;
			const metadata = options.metadata !== false;
			for (const entry of this.difficulties) {
				const media = options.media !== false && entry.id === this.activeDifficultyId;
				if (entry.id === excludeDifficultyId || (!metadata && !media)) {
					continue;
				}
				entry.history.transformStates(state => {
					if (metadata) {
						state.metadata.artist = this.projectArtist;
					}
					if (media) {
						state.music = this.projectMusic;
						state.image = this.projectImage;
					}
					return state;
				});
			}
		}

		restoreHistorySnapshot(snapshot) {
			const artist = String(snapshot.metadata?.artist ?? this.projectArtist);
			const artistChanged = artist !== this.projectArtist;
			const music = String(this.projectMusic || this.model.music || "");
			const image = String(this.projectImage || this.model.image || "");
			this.model.restore(snapshot);
			if (!this.model.music && music) {
				this.model.music = music;
			}
			if (!this.model.image && image) {
				this.model.image = image;
			}
			this.projectMusic = String(this.model.music || "");
			this.projectImage = String(this.model.image || "");
			this._normalizeGroupSelectionScope();
			this._invalidatePlaybackSchedule();
			if (artistChanged) {
				this.projectArtist = artist;
				this.syncProjectHistorySharedFields({ excludeDifficultyId: this.activeDifficultyId, media: false });
			}
			this.syncProjectSharedFields();
			if (!this.audio?.playing && typeof this.audio?.seek === "function") {
				this.audio.seek(this.currentSeconds());
			}
		}
	};
