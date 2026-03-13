import AgentNetworkSection from "@/components/AgentNetworkSection";

export default function Home() {
  return (
    <section className="network" id="network">
      <div className="network-inner">
        <AgentNetworkSection standalone={false} />
      </div>
    </section>
  );
}