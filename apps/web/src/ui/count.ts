const format = new Intl.NumberFormat("en-GB");

export const count = (value: number) => format.format(value);
