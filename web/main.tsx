import { createRoot } from "react-dom/client";
import { Dashboard } from "./Dashboard.tsx";
import { Handover } from "./Handover.tsx";
import { Support } from "./Support.tsx";
import "./style.css";

createRoot(document.getElementById("root")!).render(
  location.pathname === "/handover" ? <Handover /> : location.pathname === "/dashboard" ? <Dashboard /> : <Support />,
);
