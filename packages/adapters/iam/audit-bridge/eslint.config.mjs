import base from "@architecture/eslint-config";
import adapter from "@architecture/eslint-config/adapter";
import architecture from "@architecture/eslint-config/architecture";

export default [...base, ...architecture, ...adapter];
