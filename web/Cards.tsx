import { useEffect, useState } from "react";
import { api, type CardKind, type PageData } from "./api.ts";

function PukCard() {
  const [lines, setLines] = useState<{ id: string; name: string; phoneNumber: string; puk: string }[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api<typeof lines>("/puk").then(setLines, () => setFailed(true));
  }, []);
  return (
    <section className="card">
      <h2>PUK codes</h2>
      <p className="alert">Don't read the code aloud: the call is recorded. Ten wrong tries block the SIM for good.</p>
      {failed && <p>The codes couldn't be loaded.</p>}
      <dl>
        {lines.map((line) => (
          <div key={line.id}>
            <dt>
              {line.name}
              <small>{line.phoneNumber}</small>
            </dt>
            <dd>{line.puk}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function Card({ kind, data }: { kind: CardKind; data: PageData }) {
  if (kind === "puk") return <PukCard />;
  if (kind === "bill") {
    const bill = data.bills.bills[0]!;
    return (
      <section className="card">
        <h2>Latest bill, {bill.issued}</h2>
        <dl>
          {bill.charges.map((item) => (
            <div key={item.charge}>
              <dt>{item.charge}</dt>
              <dd>{item.amount}</dd>
            </div>
          ))}
          <div className="total">
            <dt>Total</dt>
            <dd>{bill.total}</dd>
          </div>
          {bill.credits.map((credit) => (
            <div key={credit.for}>
              <dt>Credit for {credit.for}</dt>
              <dd>-{credit.amount}</dd>
            </div>
          ))}
          {bill.still_to_pay && (
            <div className="total">
              <dt>Still to pay</dt>
              <dd>{bill.still_to_pay}</dd>
            </div>
          )}
        </dl>
        <p>This bill is {bill.status}.</p>
      </section>
    );
  }
  if (kind === "service") {
    const { outages, broadband, technician_visits } = data.service;
    const speeds = [
      ["Your plan", broadband.plan_speed],
      ["Line to the router", broadband.speed_to_router],
      ["On Wi-Fi", broadband.speed_on_wifi],
    ] as const;
    return (
      <section className="card">
        <h2>Your broadband</h2>
        <p>{broadband.finding}.</p>
        {outages.map((outage) => (
          <p className="alert" key={outage.description}>
            {outage.description} Expected fix: {outage.expected_fix}.
          </p>
        ))}
        <dl>
          {speeds.map(([name, speed]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{speed.replace(" megabits per second", " Mbps")}</dd>
            </div>
          ))}
          {technician_visits.map((visit) => (
            <div key={visit.id}>
              <dt>
                Technician visit<small>{visit.reason}</small>
              </dt>
              <dd>{visit.time}</dd>
            </div>
          ))}
        </dl>
      </section>
    );
  }
  const rows =
    kind === "usage"
      ? data.usage.lines.map((line) => ({
          id: line.id,
          title: line.name,
          detail: [data.phoneNumbers[line.id], ...(line.packs_added ?? [])].filter(Boolean).join(", "),
          value: line.data_left === "unlimited" ? `${line.data_used} used` : `${line.data_left} left`,
        }))
      : data.account.lines.map((line) => ({
          id: line.id,
          title: `${line.name}, ${line.plan}`,
          detail: [
            data.phoneNumbers[line.id],
            line.contract.replace("ends", "contract ends"),
            line.sim === "blocked" && "SIM blocked",
            line.sim_order && `ordered: ${line.sim_order}`,
            line.roaming === "off" && "roaming off",
            line.paid_services_from_other_companies === "blocked" && "paid services blocked",
          ]
            .filter(Boolean)
            .join(", "),
          value: line.price_per_month,
        }));
  return (
    <section className="card">
      <h2>{kind === "usage" ? "Data this month" : "Your plans"}</h2>
      <dl>
        {rows.map((row) => (
          <div key={row.id}>
            <dt>
              {row.title}
              <small>{row.detail}</small>
            </dt>
            <dd>{row.value}</dd>
          </div>
        ))}
        {kind === "plan" && (
          <div className="total">
            <dt>
              Every month
              <small>
                {data.account.offers
                  .filter((offer) => offer.status === "accepted")
                  .map((offer) => offer.title)
                  .join(", ")}
              </small>
            </dt>
            <dd>{data.account.monthly_total}</dd>
          </div>
        )}
      </dl>
    </section>
  );
}
