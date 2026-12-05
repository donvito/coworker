import type { ReactNode } from "react";
import { Icon } from "./Icon";
import { stepDetail, stepIcon, stepLabel, summarizeSteps, type ToolStep } from "../lib/tool-activity";

/** A collapsed, plain-language view of what the coworker did, with the steps one click away. */
export function ToolActivity({ steps, children }: { steps: readonly ToolStep[]; children?: ReactNode }) {
  if (steps.length === 0) return children ? <>{children}</> : null;
  const summary = summarizeSteps(steps);
  const waiting = !summary.running && steps.some((step) => step.state === "approval");
  const state = summary.running ? "running" : summary.failed > 0 ? "failed" : waiting ? "approval" : "done";
  return (
    <div className="tool-activity-wrap">
      <details className={`tool-activity tool-activity-${state}`}>
        <summary aria-label={`${summary.headline}. Show ${summary.total === 1 ? "step" : "steps"}`}>
          <span className="tool-activity-status" aria-hidden="true">
            {summary.running ? <span className="tool-activity-spinner" /> : <Icon name={summary.failed > 0 ? "alert" : waiting ? "shield" : "check"} />}
          </span>
          <span className="tool-activity-headline">
            <strong>{summary.headline}</strong>
            {summary.total > 1 && summary.breakdown ? <small>{summary.breakdown}</small> : null}
          </span>
          {summary.failed > 0 ? (
            <span className="tool-activity-problem">
              {summary.failed === 1 ? "1 problem" : `${summary.failed} problems`}
            </span>
          ) : null}
          <span className="tool-activity-toggle">
            {summary.total === 1 ? "Details" : `${summary.total} steps`}
          </span>
        </summary>
        <ol className="tool-activity-steps">
          {steps.map((step) => {
            const detail = stepDetail(step);
            return (
              <li className={`tool-activity-step tool-activity-step-${step.state}`} key={step.id} title={step.name}>
                <Icon name={step.state === "failed" || step.state === "retried" ? "alert" : step.state === "approval" || step.state === "skipped" ? "shield" : stepIcon(step.name)} />
                <span>
                  <span>{stepLabel(step)}</span>
                  {detail ? <small>{detail}</small> : null}
                  {(step.state === "failed" || step.state === "retried") && step.error ? (
                    <small className="tool-activity-error">{step.error}</small>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ol>
      </details>
      {children}
    </div>
  );
}
