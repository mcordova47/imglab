import ReactDOM from "react-dom/client";
import { App } from "./ui/App";
import "./styles.css";

// No StrictMode: it double-runs effects, which would initialise the GPU twice.
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<App />);
