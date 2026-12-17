import { StarFilledIcon, StarIcon } from '@/components/icons/Transport';
import { favoriteErrorMessage } from '@/data/music/favoriteSongs';
import { useFavoriteStatus, useSetFavorite, useSignedIn } from '@/data/music/queries';
import { toast } from '@/state/toast';

interface FavoriteButtonProps {
  videoId: string | null;
  className?: string;
  size?: number;
}

/**
 * Apple's Favorite star, backed by membership in the "Favorite Songs" user
 * playlist. Only shown signed in; missing playlists surface an explicit error
 * instead of creating one implicitly.
 */
export function FavoriteButton({ videoId, className, size = 18 }: FavoriteButtonProps) {
  const signedIn = useSignedIn();
  const status = useFavoriteStatus(videoId);
  const setFavorite = useSetFavorite();
  if (!signedIn || !videoId) return null;
  const favorite = status.favorite;
  return (
    <button
      className={className}
      aria-label={favorite ? 'Remove from Favorite Songs' : 'Add to Favorite Songs'}
      aria-pressed={favorite}
      disabled={status.isPending || setFavorite.isPending}
      onClick={(event) => {
        event.stopPropagation();
        setFavorite.mutate(
          { videoId, favorite: !favorite },
          { onError: (error) => toast(favoriteErrorMessage(error)) },
        );
      }}
    >
      {favorite ? <StarFilledIcon size={size} /> : <StarIcon size={size} />}
    </button>
  );
}
