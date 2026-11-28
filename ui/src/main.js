import { createApp } from "vue";
import { installElements } from "./components/element.js";
import "element-plus/dist/index.css";
import "element-plus/theme-chalk/dark/css-vars.css";
import "./styles.css";
import App from "./App.vue";
const app = createApp(App);
installElements(app);
app.mount("#app");
