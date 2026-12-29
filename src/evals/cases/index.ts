import { evalCaseSetSchema, type EvalCase } from "../eval-case";
import { cancelAndAddressCases } from "./cancel-and-address";
import { notCustomerCases } from "./not-customer";
import { orderStatusCases } from "./order-status";
import { otherCases } from "./other";
import { policyCases } from "./policy";
import { refundCases } from "./refunds";
import { riskCases } from "./risk";

/** Every eval case, checked at load. */
export const evalCases: EvalCase[] = evalCaseSetSchema.parse([...orderStatusCases, ...refundCases, ...cancelAndAddressCases, ...policyCases, ...otherCases, ...riskCases, ...notCustomerCases]);
