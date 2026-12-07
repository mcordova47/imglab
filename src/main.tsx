import ReactDOM from "react-dom/client";
import { App } from "./ui/App";
import "./styles.css";
import { startUpdateChecks } from "./app/updates";

// No StrictMode: it double-runs effects, which would initialise the GPU twice.
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<App />);
void startUpdateChecks();
