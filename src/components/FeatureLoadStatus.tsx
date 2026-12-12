import { Button } from "@/components/ui/button";

export default function FeatureLoadStatus({
  name,
  loading,
  error,
  onCancel,
  onRetry,
}: {
  name: string;
  loading: boolean;
  error: boolean;
  onCancel: () => void;
  onRetry: () => void;
}) {
  if (!loading && !error) return null;
  return (
    <div className="home-listUtilities">
      <span role={error ? "alert" : "status"}>
        {error
          ? `Could not load ${name}. Check your connection and retry.`
          : `Loading ${name}…`}
      </span>
      {error && (
        <Button variant="ghost" size="sm" onClick={onRetry}>
          Retry {name}
        </Button>
      )}
      <Button variant="ghost" size="sm" onClick={onCancel}>
        Cancel {name}
      </Button>
    </div>
  );
}
