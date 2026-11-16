import { Planned } from "@/components/ui";

export default function Page() {
  return (
    <Planned
      title="Analytics (next milestone)"
      icon="M5 20V10m7 10V4m7 16v-7"
      holds={["Views and retention", "Likes, comments, shares, saves", "Followers gained", "Per video, per channel"]}
      waitsFor="a connected analytics source"
    >
      <p className="text-sm">
        Views, retention, likes, comments, shares, saves and followers from connected sources only. No analytics source is connected yet
        (Buffer post metrics need a personal key; Metricool is not connected), so nothing is shown rather than zeros.
      </p>
    </Planned>
  );
}
