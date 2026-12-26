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
            <dt>Total, {bill.status}</dt>
            <dd>{bill.total}</dd>
          </div>
        </dl>
      </section>
    );
  }
  if (kind === "service") {
    const { outages, broadband, faults } = data.service;
    return (
      <section className="card">
        <h2>Your service</h2>
        {outages.map((outage) => (
          <p className="alert" key={outage.description}>
            {outage.description} Expected fix: {outage.expected_fix}.
          </p>
        ))}
        <dl>
          {broadband.map((line) => (
            <div key={line.line}>
              <dt>
                {line.line}, {line.result}
              </dt>
              <dd>{line.measured_now.replace(" megabits per second", " Mbps")}</dd>
            </div>
          ))}
          {faults.map((fault) => (
            <div key={fault.id}>
              <dt>{fault.description}</dt>
              <dd>{fault.technician_visit ? `Technician ${fault.technician_visit}` : fault.status}</dd>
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
          detail: [data.phoneNumbers[line.id], line.contract].filter(Boolean).join(", "),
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
      </dl>
    </section>
  );
}
