Name:           hello-rpm
Version:        1.2.0
Release:        1%{?dist}
Summary:        Fixture RPM for the Universal Package Builder CI
License:        MIT
URL:            https://github.com/RudraLabs-dev/universal-package-builder
# Source0 is made from the checked-out sources by the action.
Source0:        %{name}-%{version}.tar.gz
Source1:        hello-rpm.conf
BuildArch:      noarch
BuildRequires:  coreutils

%description
A tiny shell script packaged as an RPM, used to test the rpm ecosystem
of the Universal Package Builder action.

%prep
%autosetup

%build
# Nothing to compile: the package is a shell script.

%install
install -Dm0755 hello-rpm %{buildroot}%{_bindir}/hello-rpm
install -Dm0644 %{SOURCE1} %{buildroot}%{_sysconfdir}/hello-rpm.conf

%check
sh ./check-hello.sh ./hello-rpm

%files
%license LICENSE
%config(noreplace) %{_sysconfdir}/hello-rpm.conf
%{_bindir}/hello-rpm

%changelog
* Wed Dec 16 2026 Rudra Labs <developers@rudralabs.dev> - 1.2.0-1
- First package
