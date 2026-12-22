import type { PluginTurnMetricProps } from "@omp-desktop/plugin";
import { useMemo } from "react";
import { TurnOutputSpeed } from "@/agent-stream/turn-output-speed";
import { usePluginContributions } from "./hooks";
import type { RegisteredPluginContribution } from "./registry";
import { PluginView } from "./view";

export function useTurnMetricContributions(hostId: string | undefined) {
  const contributions = usePluginContributions("metric");
  return useMemo(() => {
    const metrics =
      hostId === undefined
        ? []
        : contributions.filter(
            ({ instance }) =>
              instance.installation.owner === "desktop" || instance.hostId === hostId,
          );
    return {
      metrics,
      overridesOutputSpeed: metrics.some(({ contribution }) => contribution.id === "output-speed"),
    };
  }, [contributions, hostId]);
}

export function TurnMetricContributions({
  metrics,
  metricProps,
}: {
  metrics: readonly RegisteredPluginContribution<"metric">[];
  metricProps: PluginTurnMetricProps;
}) {
  return metrics.map(({ key, instance, contribution }) => {
    const Metric = contribution.component;
    return (
      <PluginView key={key} instance={instance} hostId={metricProps.hostId}>
        <Metric {...metricProps} />
      </PluginView>
    );
  });
}

export function TurnMetrics(props: PluginTurnMetricProps) {
  const { metrics, overridesOutputSpeed } = useTurnMetricContributions(props.hostId);
  return (
    <>
      {!overridesOutputSpeed ? <TurnOutputSpeed {...props} /> : null}
      <TurnMetricContributions metrics={metrics} metricProps={props} />
    </>
  );
}
