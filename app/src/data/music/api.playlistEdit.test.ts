import { describe, expect, it } from 'vitest';
import { addedSetVideoId } from './api';

describe('addedSetVideoId', () => {
  it('reads the matching entry setVideoId from an edit_playlist add response', () => {
    const data = {
      playlistEditResults: [
        { playlistEditVideoAddedResultData: { videoId: 'other', setVideoId: 'set-other' } },
        { playlistEditVideoAddedResultData: { videoId: 'v1', setVideoId: 'set-v1' } },
      ],
    };
    expect(addedSetVideoId(data, 'v1')).toBe('set-v1');
  });

  it('returns null when YouTube did not return an entry for the video', () => {
    expect(addedSetVideoId({}, 'v1')).toBeNull();
    expect(addedSetVideoId(null, 'v1')).toBeNull();
    expect(
      addedSetVideoId(
        { playlistEditResults: [{ playlistEditVideoAddedResultData: { videoId: 'v2', setVideoId: 'x' } }] },
        'v1',
      ),
    ).toBeNull();
  });
});
