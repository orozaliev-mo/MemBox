import "./styles/tokens.css";
import "./styles/global.css";
import { startApp } from "./startApp";

const root = document.getElementById("root");
if (!root) throw new Error("Не найден корневой элемент");

void startApp(root);
