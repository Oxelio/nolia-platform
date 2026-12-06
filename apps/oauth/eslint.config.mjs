import base from "@architecture/eslint-config";
import architecture from "@architecture/eslint-config/architecture";
import node from "@architecture/eslint-config/node";

export default [...base, ...node, ...architecture];
