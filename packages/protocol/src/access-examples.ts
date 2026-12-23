import type { AccessOpening } from "./access.ts";

/** Exchanges with their commitment and number, which every app is tested against. */
export const accessNumberExamples: readonly {
  says: string;
  opening: AccessOpening;
  value: string;
  commitment: string;
  number: string;
}[] = [
  {
    says: "a phone asks for one computer",
    opening: {
      random: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
      key: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
      name: "Pixel 6",
      computers: [
        {
          id: "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10",
          hostKeys: [
            {
              type: "ssh-ed25519",
              encoded: "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB",
            },
          ],
        },
      ],
    },
    value: "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=",
    commitment: "Nn6NyV8m8bE584+QiF/GebuK8pmdhmRr3EHWoE+1BLY=",
    number: "369536",
  },
  {
    says: "another key",
    opening: {
      random: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
      key: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=",
      name: "Pixel 6",
      computers: [
        {
          id: "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10",
          hostKeys: [
            {
              type: "ssh-ed25519",
              encoded: "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB",
            },
          ],
        },
      ],
    },
    value: "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=",
    commitment: "bZ/4Y38wvjvjMGfYmtCHGIB1XRKTCMjGWLMVdurK3i4=",
    number: "444555",
  },
  {
    says: "another host key",
    opening: {
      random: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
      key: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
      name: "Pixel 6",
      computers: [
        {
          id: "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10",
          hostKeys: [
            {
              type: "ssh-ed25519",
              encoded: "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEC",
            },
          ],
        },
      ],
    },
    value: "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=",
    commitment: "TdTp4dveMAeN9HJDBoMHR5KqUtEJnMfSK9yo3jVyLPE=",
    number: "086839",
  },
  {
    says: "another value",
    opening: {
      random: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
      key: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
      name: "Pixel 6",
      computers: [
        {
          id: "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10",
          hostKeys: [
            {
              type: "ssh-ed25519",
              encoded: "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB",
            },
          ],
        },
      ],
    },
    value: "CgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgo=",
    commitment: "Nn6NyV8m8bE584+QiF/GebuK8pmdhmRr3EHWoE+1BLY=",
    number: "612345",
  },
  {
    says: "a computer with two host keys, and a second computer",
    opening: {
      random: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
      key: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
      name: "Köksdator 🍳",
      computers: [
        {
          id: "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10",
          hostKeys: [
            {
              type: "ssh-ed25519",
              encoded: "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB",
            },
            {
              type: "ecdsa-sha2-nistp256",
              encoded: "AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABB",
            },
          ],
        },
        {
          id: "8c3d5e7f-1a2b-4c3d-8e9f-a0b1c2d3e4f5",
          hostKeys: [
            {
              type: "ssh-ed25519",
              encoded: "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB",
            },
          ],
        },
      ],
    },
    value: "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=",
    commitment: "u7M2bZmhmyQImh97qWIuGfRa+rcxEWIUzkJaDkHVBU0=",
    number: "303232",
  },
  {
    says: "a number with zeros in front",
    opening: {
      random: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
      key: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
      name: "Pixel 6",
      computers: [
        {
          id: "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10",
          hostKeys: [
            {
              type: "ssh-ed25519",
              encoded: "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB",
            },
          ],
        },
      ],
    },
    value: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAaE=",
    commitment: "Nn6NyV8m8bE584+QiF/GebuK8pmdhmRr3EHWoE+1BLY=",
    number: "000944",
  },
];
