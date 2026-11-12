import { Card } from "@/components/ui";

export default function Page() {
  return (
    <Card title="Analytics (next milestone)">
      <p className="text-sm">
        Views, retention, likes, comments, shares, saves and followers from connected sources only. No analytics source is connected yet
        (Buffer post metrics need a personal key; Metricool is not connected), so nothing is shown rather than zeros.
      </p>
    </Card>
  );
}
