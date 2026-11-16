import { Planned } from "@/components/ui";

export default function Page() {
  return (
    <Planned
      title="Repurpose (next milestone)"
      icon="M4 7h11l-3-3m3 3-3 3M20 17H9l3 3m-3-3 3-3"
      holds={["Alternative hooks", "New original versions", "Carousels", "LinkedIn and X posts", "Localised scripts"]}
    >
      <p className="text-sm">
        Alternative hooks, new original versions, carousels, LinkedIn/X posts and localised scripts from an approved video, each with its
        own approval and a link back to its source. Next milestone.
      </p>
    </Planned>
  );
}
