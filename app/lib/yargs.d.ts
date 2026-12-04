// Yargs 18 uses a package export without declarations for the Node entry point.
declare module 'yargs/yargs' {
    export default function yargs(): any
}
